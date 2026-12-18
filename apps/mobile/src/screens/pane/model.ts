// Display rules for Pane cards. Pure functions, no UI dependency, tested in Node.
// Text uses i18n keys; the caller passes in the translation function.
import { clockOf } from '../../sync/stale.ts';
import { askText } from '../../ui/plainText.ts';
import { taskTitle, type Card, type CmdExplain, type DiffLine, type QuestionPart, type Quota, type Task } from '../../sync/ledger.ts';
import { lines as lineCount, projectLine, shortProject, siteOf, toolName } from '../../ui/fmt.ts';

type Tr = (key: string, opts?: Record<string, unknown>) => string;

export type Choice = { id: string; label: string; primary: boolean };

export type CardView = {
  id: string;
  taskId: string;
  /** This task is asked a 3rd time within 10 minutes: the card offers "no need to ask for this task for 1 hour" */
  pause?: boolean;
  typeLabel: string;
  source: string; // Which task it came from (with the PC name after it when 2+ PCs are connected)
  project: string;
  projectLine?: string; // Top gray small line of the card header: the project, with the one made in a copy appended; absent when same as the task name
  title: string;
  short?: string; // Title in the Home row: the thing to decide itself, without a lead-in like "Wants to run a command:"
  body?: string; // Full command text etc.
  since: number; // When it was asked (milliseconds), for sorting; 0 if the time is bad
  inline: boolean; // Whether it can be answered on the card
  note?: string; // Explanation when it can't be answered on the card; for "window asks you" it is this turn's summary
  noteLines?: number; // How many lines at most to show on the card (full text in task details)
  choices: Choice[];
  // 2026-11-07
  kind: string;
  diff?: DiffLine[]; // Editing a file: shown on the card if within 12 lines
  options?: { id: string; label: string; description?: string }[]; // With three or four options, one per row, with descriptions
  sayNote?: string; // Merge, release: below the buttons "Will send to the window for you: ..."
  extras?: Choice[]; // Only on the decision bar in task details: always allow this command, stop asking for later file edits
  lines?: string[]; // Release card: what was merged since the last release
  subtitle?: string; // One line of ordinary small text under the title (release card "N things merged since the last release")
  glyph?: 'command' | 'edit' | 'web'; // The round icon at the top left of a permission card, by tool
  explain?: ExplainView; // Running a command: impact, plain-language steps, with the original command collapsed by default
  merge?: MergeView; // Merge card: what it did and which files changed, placed before the title
  parts?: QuestionPart[]; // Several questions asked at once: Pane lists one per row, task details answers them together
  /** Claude just drew a figure in the same turn before the question: the Home card gets an extra row "With a drawing, tap to see it"; the drawing is in the task page's conversation and isn't drawn on the card */
  drawing?: boolean;
  /** A collapsed section, tap to see the full text (the task description for "suggest a new task") */
  fold?: { label: string; less: string; text: string };
  /** No "None of these, write my own" row ("suggest a new task" has only three ways to reply) */
  noOwn?: boolean;
  /** "Needs the PC" card: only "Got it"; text written at the bottom of the conversation page is sent to the window as usual and isn't treated as the answer to this card; Home doesn't offer "write my own" either */
  atComputer?: boolean;
};

/** Merge card face and "Details" ("Merge into main" must be understandable, so the card first says what this turn did). */
export type MergeView = {
  subjects?: string[]; // One per row under "This turn did:": the note Claude writes each time it saves changes, older ones on top
  subjectsShown: number; // How many to show first; for more, tap "Expand"
  subjectsMore?: string; // "{n} more"
  didLabel: string; // "Claude said last:"
  did?: string; // What the window said last: with a "this turn did" it goes under "Details", without it it goes on the card face
  didOnFace: boolean;
  files?: string; // "Changed 13 files: a.md, b.md, c.md...", on the card face
  filesAll?: string; // All the file names once expanded
  more: string; // "Expand"
  less: string; // "Collapse"
  details: string; // "Details"
  says?: string; // "Will say to the window for you: ...", under "Details"
};

/** The buttons of the PC client itself on "window asks you" (commit, open a pull request, merge) are written in plain language. */
export function closingLabel(o: { label: string; app?: string }, main: string | undefined, tr: Tr): string {
  if (o.app === 'commit') return tr('pane.closingAppCommit');
  if (o.app === 'create_pr') return tr('pane.closingAppPr');
  if (o.app === 'merge') return tr('pane.closingAppMerge', { main: main ?? 'main' });
  return o.label;
}

/** "Changed N files: ...": list at most 3 names first, file names only without paths. */
export function mergeFiles(n: number | undefined, names: string[] | undefined, all: boolean, tr: Tr): string | undefined {
  if (!n) return undefined;
  const short = (names ?? []).map((x) => x.split('/').pop() ?? x);
  if (short.length === 0) return tr('pane.mergeFilesN', { n });
  const shown = all ? short : short.slice(0, 3);
  return tr('pane.mergeFiles', { n, names: shown.join(tr('pane.mergeSep')) + (!all && n > shown.length ? '…' : '') });
}

/** The plain-language part of a run-command card; the text is already translated. */
export type ExplainView = {
  impact: 'read' | 'local' | 'remote' | 'delete' | 'unknown';
  impactText: string;
  head?: string; // Two or more steps: "Will do these steps:"
  steps: string[]; // With two or more steps, prefixed with 1. 2.; with one step it is the whole sentence "Will do: ..."
  more?: string; // "N more steps, see the original command"
  rawLabel: string; // "Original command"
  rawOpen: boolean; // Expanded at the start (commands not recognized)
};

const IMPACTS = new Set(['read', 'local', 'remote', 'delete', 'unknown']);

export function explainView(e: CmdExplain | undefined, tr: Tr): ExplainView | undefined {
  if (!e || !Array.isArray(e.steps)) return undefined;
  const impact = (IMPACTS.has(e.impact) ? e.impact : 'unknown') as ExplainView['impact'];
  const sentence = (s: { k: string; x?: string }) => {
    // i18next treats dots as hierarchy and _other as plural: step keys use hyphens in the phone copy (git.fetch -> git-fetch)
    const key = `pane.explain.step.${String(s.k).replace(/\./g, '-')}`;
    const t = tr(key, s.x === undefined ? undefined : { x: s.x });
    // A step newer PCs recognize but this phone version doesn't: write its name
    return t === key ? (s.x ?? s.k) : t;
  };
  const steps = e.steps.map(sentence);
  return {
    impact,
    impactText: tr(`pane.explain.impact.${impact}`),
    head: steps.length > 1 ? tr('pane.explain.stepsHead') : undefined,
    steps: steps.length === 1 ? [tr('pane.explain.one', { x: steps[0] })] : steps,
    more: e.more && e.more > 0 ? tr('pane.explain.more', { n: e.more }) : undefined,
    rawLabel: tr('pane.explain.raw'),
    rawOpen: impact === 'unknown',
  };
}

/** Within how many changed lines to show directly on the card (12 lines for now). */
export const INLINE_DIFF_MAX = 12;

const CHOICE_KEY: Record<string, string> = { allow: 'pane.allow', deny: 'pane.deny', approve: 'pane.approve', reject: 'pane.reject', allow_always: 'pane.allowAlways', allow_edits: 'pane.allowEdits', explain: 'pane.explain.button' };
const EXTRA = new Set(['allow_always', 'allow_edits']);

export function cardView(c: Card, tasks: Task[], now: number, tr: Tr): CardView {
  const task = tasks.find((t) => t.id === c.task_id);
  const base = {
    id: c.id,
    taskId: c.task_id,
    // With two or more PCs connected, say which one (add the PC name on the card)
    source: task ? (task.pc_label ? `${taskTitle(task, tr)} · ${task.pc_label}` : taskTitle(task, tr)) : '',
    project: task?.project ?? '',
    ...(task ? (() => {
      const p = projectLine(task.project, task.in_copy, taskTitle(task, tr), tr);
      return p ? { projectLine: p } : {};
    })() : {}),
    since: Date.parse(c.since) || 0,
    kind: c.kind,
  };
  // Deny on the left, allow on the right ("Deny", "Allow"), with the primary button on the right
  const fixed = (choices: unknown): Choice[] => {
    const list = (Array.isArray(choices) ? (choices as string[]) : []).filter((x) => !EXTRA.has(x));
    // "Deny" leftmost, "Don't understand" in the middle, "Allow" rightmost
    const rank = (x: string) => (x === 'deny' || x === 'reject' ? 0 : x === 'explain' ? 1 : 2);
    const ordered = [...list].sort((a, b) => rank(a) - rank(b));
    return ordered.map((id, i) => ({ id, label: tr(CHOICE_KEY[id] ?? id), primary: i === ordered.length - 1 }));
  };
  switch (c.kind) {
    case 'permission': {
      const p = c as Extract<Card, { kind: 'permission' }>;
      // "Allow anything starting with npx vitest from now on": remember a class, not the whole command
      const extras = (Array.isArray(p.choices) ? p.choices : [])
        .filter((x) => EXTRA.has(x))
        .map((id) => ({ id, label: id === 'allow_always' && p.always ? tr('pane.allowAlwaysKind', { kind: p.always }) : tr(CHOICE_KEY[id]), primary: false }));
      // A 3rd ask within 10 minutes gives a one-tap "let go"
      const pause = (p.asks_recent ?? 0) >= 3 ? { pause: true } : {};
      const tool = p.tool ?? (p.command ? 'bash' : '');
      if (tool === 'edit' || tool === 'write') {
        // Editing a file: within 12 lines, show the changes on the card to answer; more takes just one row, tap in to see the full changes.
        // How much changed is written "Added 86 lines · Removed 4 lines", and the half that is 0 is omitted
        const lines = p.diff ?? [];
        const counts = lineCount(p.add ?? lines.filter((l) => l.op === '+').length, p.del ?? lines.filter((l) => l.op === '-').length, tr);
        const small = lines.length > 0 && lines.length <= INLINE_DIFF_MAX;
        return {
          ...base,
          glyph: 'edit',
          typeLabel: tr('pane.typePermEdit'),
          title: tr('pane.editFile', { file: p.file ?? '' }),
          ...(counts ? { subtitle: counts } : {}),
          diff: small ? lines : undefined,
          inline: small,
          choices: small ? fixed(p.choices) : [],
          extras,
          ...pause,
        };
      }
      if (tool === 'web_fetch') {
        return { ...base, glyph: 'web', typeLabel: tr('pane.typePermWeb'), title: siteOf(p.url) ? tr('pane.readSite', { site: siteOf(p.url) }) : tr('pane.readWeb'), body: p.url, inline: true, choices: fixed(p.choices), extras: [], ...pause };
      }
      if (tool === SET_MODE_TOOL) {
        // The desktop app's own consent box: setting a task to a more hands-off mode needs one tap. Written in plain language, without the tool name and parameters
        const m = setModeAsk(p.params);
        if (m) return { ...base, glyph: 'command', typeLabel: tr('mode.title'), title: tr('mode.askSet', { mode: tr(`mode.${m.mode}`) }), body: tr('mode.askSetBody', { name: m.name, mode: tr(`mode.${m.mode}`) }), inline: true, choices: fixed(p.choices), extras: [] };
      }
      if (tool !== 'bash') {
        // A tool not recognized shows its original name and the original parameters
        return { ...base, glyph: 'web', typeLabel: tr('pane.typePermOther'), title: tr('pane.useTool', { tool: toolName(tool) }), body: p.params, inline: true, choices: fixed(p.choices), extras: [], ...pause };
      }
      const explain = explainView(p.explain, tr);
      return { ...base, glyph: 'command', typeLabel: tr('pane.typePermRun'), title: p.title ? tr('pane.runCommandTitle', { title: p.title }) : tr('pane.runOneCommand'), ...(p.title ? { short: p.title } : {}), body: p.command, inline: true, choices: fixed(p.choices), extras, explain, ...pause };
    }
    case 'question': {
      const q = c as Extract<Card, { kind: 'question' }>;
      // This question was asked about a figure: the card gives a reminder, and the figure itself is seen on the task page
      const pic = q.drawing === true ? { drawing: true } : {};
      // Several asked at once (it used to keep only the first and send people back to the PC to answer): the card lists each question, tap in to answer together
      const parts = Array.isArray(q.questions) && q.questions.length > 1 ? q.questions : undefined;
      if (parts && !q.closing) {
        const n = parts.length;
        return {
          ...base,
          ...pic,
          typeLabel: tr('pane.typeQuestionParts', { n }),
          title: tr('pane.answerParts', { n, task: task ? taskTitle(task, tr) : '' }),
          lines: parts.map((p) => p.question),
          inline: false,
          note: tr('pane.partsTap'),
          choices: [],
          parts,
        };
      }
      const options = q.options ?? [];
      // A question allowing several choices: tap in and check them one by one, sent together once checked (it used to send people back to the PC to answer)
      if (q.multi && !q.free_text && !q.closing && options.length) {
        return { ...base, ...pic, typeLabel: tr('pane.typeQuestionMulti'), title: q.question, inline: false, choices: [], parts: [{ question: q.question, options, multi: true }] };
      }
      const multi = !!q.multi || !!q.free_text;
      // Window asks you: Claude's words to you at the end of a turn. Tapping a button sends the words on the button to the window for you;
      // other replies are typed after tapping into task details (previously something like "Was the trash emptied?" gave nothing on the phone).
      // Buttons like "Commit" on the PC are carried over in plain language; the question has this turn's summary under it,
      // at most 2 lines on the card; the line under the buttons "If none fit, tap in and type to reply" is removed.
      // The window proposes starting another task: first say which window and what other task it wants to start;
      // the task description is collapsed; three buttons: Start (CouchShip starts it separately), Do it in this window, Not needed. The kind where the window waits on the PC for someone to choose can't be answered on the phone, which only says to go back to the PC and tap
      if (q.proposal) {
        const pr = q.proposal;
        const fold = pr.prompt?.trim() ? { fold: { label: tr('pane.proposalShow'), less: tr('pane.proposalHide'), text: pr.prompt.trim() } } : {};
        if (pr.wait) {
          return { ...base, ...fold, typeLabel: tr('pane.typeProposal'), title: tr('pane.proposalWaitTitle'), ...(pr.title?.trim() ? { subtitle: pr.title.trim() } : {}), inline: false, note: tr('pane.proposalWaitNote'), choices: [], noOwn: true };
        }
        const keys: Record<string, string> = { new_task: 'pane.proposalStart', here: 'pane.proposalHere', drop: 'pane.proposalDrop' };
        const choices = options.map((o, i) => ({ id: o.id, label: o.app && keys[o.app] ? tr(keys[o.app]) : o.label, primary: i === 0 }));
        return {
          ...base,
          ...fold,
          typeLabel: tr('pane.typeProposal'),
          title: pr.title?.trim() || q.question,
          short: tr('pane.proposalShort', { title: pr.title?.trim() || q.question }),
          inline: true,
          choices,
          sayNote: tr('pane.proposalNote'),
          noOwn: true,
        };
      }
      // Needs the PC: in a turn started from the phone, Claude hit something only doable on the PC. Type row "Needs the PC",
      // the large text says what to do, the small text says why it can only be done on the PC (omitted if none), with just one "Got it" (a lighter kind), no self-written reply; tapping doesn't send anything to the window
      if (q.at_computer) {
        const what = q.at_computer.what?.trim() || q.question;
        const why = q.at_computer.why?.trim();
        const ok = options[0];
        return {
          ...base,
          typeLabel: tr('pane.typeAtComputer'),
          title: what,
          short: tr('pane.atComputerShort', { what }),
          ...(why ? { subtitle: why } : {}),
          inline: true,
          choices: ok ? [{ id: ok.id, label: tr('pane.atComputerOk'), primary: false }] : [], // A lighter kind
          noOwn: true,
          atComputer: true,
        };
      }
      if (q.closing) {
        const shown = options.map((o) => ({ ...o, label: closingLabel(o, q.main_branch, tr) }));
        return {
          ...base,
          ...pic,
          typeLabel: tr('pane.typeClosing'),
          title: q.question,
          inline: true,
          note: q.text?.trim() || undefined,
          noteLines: 2,
          // "Commit" becomes plain language, then say where it is saved and what it won't do (just "record these changes" isn't understandable)
          ...(options.some((o) => o.app === 'commit') ? { sayNote: tr('pane.closingAppCommitNote') } : {}),
          choices: shown.length <= 2 ? shown.map((o, i) => ({ id: o.id, label: o.label, primary: i === 0 })) : [],
          options: shown.length > 2 ? shown : undefined,
        };
      }
      return {
        ...base,
        ...pic,
        typeLabel: tr(q.multi ? 'pane.typeQuestionMulti' : 'pane.typeQuestion'),
        title: q.question,
        inline: !multi,
        note: multi ? tr('pane.backToPc') : undefined,
        choices: multi ? [] : options.map((o, i) => ({ id: o.id, label: o.label, primary: options.length === 2 ? i === 0 : false })),
        // Two options with descriptions are also one per row: "what happens if you pick it" has to be visible (the Mac already works this way)
        options: multi || (options.length <= 2 && !options.some((o) => o.description?.trim())) ? undefined : options,
      };
    }
    case 'plan': {
      const p = c as Extract<Card, { kind: 'plan' }>;
      // Plan approval: takes just one row, tap in to read the full text and then answer
      return { ...base, typeLabel: tr('pane.typePlan'), title: tr('pane.planTitle', { title: p.title }), short: p.title, lines: planSteps(p.text), inline: false, choices: [] };
    }
    case 'merge': {
      const m = c as Extract<Card, { kind: 'merge' }>;
      const main = m.main_branch ?? task?.main_branch ?? 'main';
      const say = m.say ?? (m.branch ? mergeSay(m.branch, main) : undefined);
      const subjects = m.subjects?.filter((x) => x.trim()) ?? [];
      const shown = 5;
      // The button says "Merge into main" directly; the card face first says what this turn did (the note Claude writes each time it saves changes),
      // and if it can't be read, shows what Claude said last; below it says what merging does and what not merging does; the exact words said for you go under "Details"
      return {
        ...base,
        typeLabel: tr('pane.typeMerge'),
        title: subjects.length ? tr('pane.mergeDoneTitle') : tr('pane.mergeNoList', { main }),
        inline: true,
        choices: [{ id: 'merge', label: tr('pane.mergeIn', { main }), primary: true }],
        sayNote: `${tr('pane.mergeAfter', { main })}\n${tr('pane.mergeLater')}`,
        merge: {
          subjects: subjects.length ? subjects : undefined,
          subjectsShown: shown,
          subjectsMore: subjects.length > shown ? tr('pane.mergeSubjMore', { n: subjects.length - shown }) : undefined,
          didLabel: tr('pane.mergeDid'),
          did: m.last_words || undefined,
          didOnFace: subjects.length === 0,
          files: mergeFiles(m.files, m.file_names, false, tr),
          filesAll: (m.file_names?.length ?? 0) > 3 ? mergeFiles(m.files, m.file_names, true, tr) : undefined,
          more: tr('pane.mergeMore'),
          less: tr('pane.mergeLess'),
          details: tr('pane.mergeDetails'),
          says: say ? tr('pane.mergeSays', { text: say }) : undefined,
        },
      };
    }
    case 'release': {
      const r = c as Extract<Card, { kind: 'release' }>;
      const items = r.items ?? [];
      // Ready to release: takes just one row on Pane, tap in to the release details (TDRL)
      return { ...base, typeLabel: tr('pane.typeRelease'), title: tr('pane.releaseTitle', { project: shortProject(r.project) }), short: tr('release.title', { project: shortProject(r.project) }), subtitle: tr('pane.releaseCount', { n: items.length }), lines: items.map((x) => x.name), inline: false, choices: [] };
    }
    default:
      return { ...base, typeLabel: tr('pane.typeUnknown'), title: tr('pane.unknownCard'), inline: false, choices: [] };
  }
}

/** How answers to several questions, or several choices on one question, are written on the button and in "Sending...": one question says what was chosen, several say "N answers". */
export function partsLabel(parts: QuestionPart[], choice: string, tr: Tr): string {
  if (parts.length > 1) return tr('detail.answersN', { n: parts.length });
  if (choice.startsWith('text:')) return choice.slice(5);
  const ids = choice.split(',');
  return parts[0].options.filter((o) => ids.includes(o.id)).map((o) => o.label).join(tr('proc.foldSep')) || choice;
}

// A computed one is remembered: if the card is unchanged, its task is unchanged, it's still the same minute, and the same language, give back the previous one (the UI recognizes it as the same, no redraw)
const views = new WeakMap<Card, { task: Task | undefined; minute: number; tr: Tr; v: CardView }>();
/** cardView for the UI, with time computed to the minute. */
/**
 * The first steps of a plan (when the Home plan card is expanded it shows the plan's name and first two steps; on Mac it is CardText.planSteps):
 * the outermost list items in the plan body ("1. ..." "- ...", unindented), each step taking only that line, with bold asterisks removed.
 */
export function planSteps(text: string | undefined, most = 2): string[] {
  const out: string[] = [];
  for (const line of (text ?? '').split(/\r?\n/)) {
    const m = line.match(/^(?:\d+[.)、]|[-*•])\s+(.+)$/);
    const words = m?.[1].replace(/\*\*|__|`/g, '').trim();
    if (words) out.push(words);
    if (out.length >= most) break;
  }
  return out;
}

/**
 * What this card needs you to do (using the official wording): head is "Needs you · Allow", "Needs you · Decide", "Needs you · Answer 2 questions"
 * "Needs you · Review plan", and what says which one (what the command does, what is asked, the plan's name), compressed to one line. The Home "needs you" card and the task page's waiting row use the same wording.
 */
export function needOfView(v: CardView, tr: (key: string, opts?: Record<string, unknown>) => string): { head: string; what?: string } {
  const one = (x: string | undefined) => x?.replace(/\s+/g, ' ').trim() || undefined;
  if (v.parts && v.parts.length > 1) return { head: tr('tasks.stAnswerN', { n: v.parts.length }), what: one(v.parts[0].question) };
  if (v.kind === 'plan') return { head: tr('tasks.stPlan'), what: one(v.short ?? v.title) };
  if (v.kind === 'release') return { head: tr('tasks.stRelease'), what: one(v.subtitle) };
  return { head: tr(v.kind === 'permission' ? 'tasks.stAllow' : 'tasks.stWaiting'), what: one(v.short ?? v.title) };
}

export function cardViewOf(c: Card, tasks: Task[], now: number, tr: Tr): CardView {
  const task = tasks.find((t) => t.id === c.task_id);
  const minute = Math.floor(now / 60_000);
  const had = views.get(c);
  if (had && had.task === task && had.minute === minute && had.tr === tr) return had.v;
  const v = cardView(c, task ? [task] : [], now, tr);
  views.set(c, { task, minute, tr, v });
  return v;
}

/** The sentence said to the window for you: like the PC core's merge_say it is the original English, and the window follows it (not UI text). */
export function mergeSay(branch: string, main: string): string {
  return `Merge ${branch} into ${main}.`;
}

/** Most recent on top (it used to be the longest waiting on top). */
export function sortCards(cards: Card[]): Card[] {
  return [...cards].sort((a, b) => Date.parse(b.since) - Date.parse(a.since));
}

// Whether it counts as waiting for you or running: one set app-wide (sync/counts.ts, which the lock screen and PC core also follow)
export { blankAsk, waitsOnYou, windowSince, waitingInWindow, waitingCount } from '../../sync/counts.ts';
import { blankAsk, waitsOnYou, windowSince } from '../../sync/counts.ts';

/** Cards tapped "handle later": still open and answerable, held in "handle later", not counted; most recent on top. */
/** Ignored ones aren't listed */
export const laterCards = (cards: Card[]): Card[] => sortCards(cards.filter((c) => c.kind !== 'merge' && c.later === true && c.ignored !== true && !blankAsk(c)));

/** "Waiting for you in the window" tapped "handle later": same as above. */
export function laterWindows(tasks: Task[], cards: Card[]): Task[] {
  return tasks.filter((t) => t.in_window?.later === true && t.in_window?.ignored !== true && !cards.some((c) => c.task_id === t.id && c.kind !== 'merge')).sort((a, b) => windowSince(b) - windowSince(a));
}

/** The few lines on a "waiting for you in the window" card. */
export type InWindowView = {
  /** What it is asking: only present if known (the card the PC brought, the permission explanation) */
  asks?: string;
  /** The options of that question: visible, but can't be answered now */
  options?: { label: string; description?: string }[];
  what: string;
  /** Where that window is and how to find it yourself */
  where: string;
  find: string;
  /** Why it can't be answered on the phone; none for ones that can be allowed "here" */
  cant?: string;
  waitedMin: number;
  canOpen: boolean;
  canStop: boolean;
  command?: string;
  /** "You said: {first sentence}" */
  yourWords?: string;
  /** "Allow here" is usable (a background window on an older PC): stop it, call it back, and allow the same command once */
  canAllow: boolean;
};

export function inWindowView(t: Task, now: number, tr: (key: string, opts?: Record<string, unknown>) => string): InWindowView {
  const i = t.in_window;
  const since = Date.parse(i?.since ?? t.last_activity);
  // How long it has waited (the "Stop it" only appears after a full 30 minutes): when the content hasn't updated, stop at that content's time and don't count the stretch when the phone wasn't listening (sync/stale.ts)
  const waitedMin = Number.isFinite(since) ? Math.max(0, Math.floor((clockOf(t, now) - since) / 60_000)) : 0;
  const app = i?.app ? (i.app === 'Terminal' ? tr('pane.iw.terminalApp') : i.app) : undefined;
  const name = i?.window_name || t.name;
  const permission = i?.waits_for === 'permission';
  // Tell what happened first: before waiting for you CouchShip spoke for you (tapped "Merge into main" on a merge card ...), start the first sentence from there
  const said = i?.said;
  const kind = said?.kind === 'merge' ? 'Merge' : said?.kind === 'release' ? 'Release' : 'Answer';
  const story = (x: string) =>
    tr(`pane.iw.story${kind}${x}`, { main: t.main_branch || 'main', when: saidWhen(said?.at, now, tr), what: i?.asked ?? '' });
  const what = said
    ? permission
      ? story(i?.asked ? '' : 'Any')
      : story('Reply')
    : permission
      ? i?.asked
        ? tr('pane.iw.askAllow', { what: i.asked })
        : tr('pane.iw.askAllowAny')
      : tr('pane.iw.askReply');
  const place = i?.place ?? 'terminal';
  const doing = tr(`pane.iw.doing${kind}`);
  const where =
    place === 'background'
      ? i?.brought_back
        ? said
          ? tr('pane.iw.whereBack', { doing })
          : tr('pane.iw.whereBackAny')
        : tr('pane.iw.whereBg')
      : place === 'claude_app'
        ? tr('pane.iw.whereApp', { name })
        : place === 'app' && app
          ? tr('pane.iw.whereIn', { app })
          : tr('pane.iw.whereTerm');
  const find =
    place === 'background' ? tr('pane.iw.findBg', { id: i?.short_id ?? '' }) : place === 'claude_app' ? tr('pane.iw.findApp', { name }) : place === 'app' && app ? tr('pane.iw.findIn', { app }) : tr('pane.iw.findTerm');
  const canAllow = i?.can_allow === true;
  // The PC brought that question (CouchShip isn't in that window now, it can see but not answer): still write what is asked and what can be chosen
  const q = i?.card?.kind === 'question' ? (i.card as Extract<Card, { kind: 'question' }>) : undefined;
  const qs = q?.questions?.length ? q.questions : undefined;
  const why = i?.no_answer === 'no_plugin' ? 'pane.iw.cantNoPlugin' : i?.no_answer === 'not_here' ? 'pane.iw.cantNotHere' : 'pane.iw.onlyThere';
  return {
    ...(qs ? { asks: qs.map((x) => x.question).join(' ') } : q ? { asks: q.question, options: q.options } : permission && i?.asked ? { asks: i.asked } : {}),
    what,
    where,
    find,
    ...(canAllow ? {} : { cant: tr(why) }),
    waitedMin,
    canOpen: i?.can_open === true,
    // Background run, "Stop it" only after waiting 30 minutes or more
    canStop: i?.can_stop === true && waitedMin >= 30,
    command: i?.command ?? undefined,
    yourWords: t.asked ? tr('pane.iw.yourWords', { text: t.asked }) : undefined,
    canAllow,
  };
}

/** The time of speaking for you: "Today 18:32", "Yesterday 18:32", "27 Nov 18:32". */
export function saidWhen(at: string | undefined, now: number, tr: (key: string, opts?: Record<string, unknown>) => string): string {
  const ms = at ? Date.parse(at) : Number.NaN;
  if (!Number.isFinite(ms)) return '';
  const d = new Date(ms);
  const day =
    d.toDateString() === new Date(now).toDateString()
      ? tr('tasks.today')
      : d.toDateString() === new Date(now - 86_400_000).toDateString()
        ? tr('tasks.yesterday')
        : tr('tasks.date', { m: d.getMonth() + 1, d: d.getDate() });
  return `${day} ${hhmm(ms)}`;
}

/** The list on Home and "View all": those awaiting your decision, most recent on top. */
export function waitingCards(cards: Card[]): Card[] {
  return sortCards(cards.filter(waitsOnYou));
}

export type QuotaView = { used: number | null; level: 'ok' | 'low' | 'high' | 'out' | 'none'; reset: string };

/**
 * Quota color tiers (consistent with Claude): yellow from 75% used (low), red from 90% (high),
 * red when used up (out) with text changed to "used up" and "when it resets". `pctLeft` is how much is left. Mac's Ring.level is the same set.
 */
export const quotaLevel = (pctLeft: number): 'ok' | 'low' | 'high' | 'out' => (pctLeft <= 0 ? 'out' : pctLeft <= 10 ? 'high' : pctLeft <= 25 ? 'low' : 'ok');

/** Percent used: the PC sends the percent remaining, and the UI shows how much is used, like Claude Code. */
export const usedPct = (pctLeft: number) => 100 - Math.max(0, Math.min(100, pctLeft));

/**
 * Quota ring: green below 75% used, yellow from 75%, red from 90%, red at 100% and says "used up" (see quotaLevel). `used` is the percent used, and the ring is filled by how much is used.
 * Reset time (same set as Mac): today's just says the time "10:20", tomorrow's "Tomorrow 10:20",
 * later "Fri 10:20". It used to give only the weekday for non-today. `tomorrow` is the word for "tomorrow"; when not given, tomorrow also gets the weekday.
 */
export function quotaView(q0: Quota | undefined, now: number, weekday: (d: Date) => string, tomorrow?: string): QuotaView {
  const q = quotaNow(q0, now);
  if (!q) return { used: null, level: 'none', reset: '' };
  const d = new Date(q.reset_at);
  if (!Number.isFinite(d.getTime())) return { used: usedPct(q.pct), level: quotaLevel(q.pct), reset: '' };
  const sameDay = new Date(now).toDateString() === d.toDateString();
  const nextDay = new Date(now + 86_400_000).toDateString() === d.toDateString();
  const hhmm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  const level = quotaLevel(q.pct);
  const reset = sameDay ? hhmm : `${nextDay && tomorrow ? tomorrow : weekday(d)} ${hhmm}`;
  return { used: usedPct(q.pct), level, reset };
}

/**
 * Past the reset time but the PC hasn't reported a new number: count from 0, and don't write a reset time either (opening in the early morning still showed last night's percent used,
 * and used-up ones were still red saying "resets 03:20"). Mac's Quota.at is the same set.
 */
export function quotaNow(q: Quota | undefined, now: number): NonNullable<Quota> | undefined {
  if (!q) return undefined;
  const at = Date.parse(q.reset_at);
  return Number.isFinite(at) && at <= now ? { pct: 100, reset_at: '' } : q;
}

export function hhmm(ms: number): string {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

/** The desktop app's "switch mode" tool (it needs consent before raising another task's mode). */
export const SET_MODE_TOOL = 'mcp__ccd_session_mgmt__set_session_permission_mode';
/** Read from that consent card's parameters: which mode to set, and which task (its name). If unreadable, show it like an unrecognized tool. */
export function setModeAsk(params: string | null | undefined): { mode: string; name: string } | null {
  try {
    const o = JSON.parse(params ?? '');
    const mode = typeof o?.mode === 'string' ? o.mode : '';
    if (!['auto', 'default', 'acceptEdits', 'plan', 'bypassPermissions'].includes(mode)) return null;
    const label = typeof o?.session === 'string' ? o.session : '';
    const name = /^"((?:[^"\\]|\\.)*)"/.exec(label)?.[1] ?? '';
    return { mode, name };
  } catch {
    return null;
  }
}

/**
 * Text copied from a card that needs your decision: for a question, the question plus one option per row (each question as a paragraph when several are asked together);
 * for other cards it is the thing itself, and for a command the original command is added. It is exactly the text visible on the card.
 */
export function cardCopyText(v: Pick<CardView, 'kind' | 'title' | 'body' | 'options' | 'parts'>): string {
  if (v.kind === 'question') return askText({ title: v.title, options: v.options, parts: v.parts });
  return [v.title, v.body ?? ''].filter((x) => x.trim() !== '').join('\n');
}
