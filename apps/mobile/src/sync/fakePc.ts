// The simulated PC client (for tests and development only; the app does not reference it). It plays the PC side following the sync protocol:
// the ledger, record first then confirm, deduplicate by msg_id, first-come-first-served answers, heartbeat. When the real PC client is built the protocol document rules, not this.
import { fakeUsage, type FakeUsageKind } from './fakeUsage.ts';
import { Inbox } from '../relay/envelope.ts';
import { openMessage, parseEnvelope, sealMessage, type Me, type Peer } from './wire.ts';
import type { AutoState, Card, Computer, DetailMessage, DailyBatch, DailyRecap, LogItem, Op, Project, RemoveReason, Task, TaskDetail, TaskDiff } from './ledger.ts';
import { MAX_FILE, openBlobPart } from './blob.ts';
import { sha256 } from '@noble/hashes/sha256';
import { b64decode, b64encode as b64 } from './wire.ts';

export type FakePcOptions = {
  me: Me;
  myAgreePub: Uint8Array;
  phone: Peer;
  topicToPhone: string; // pp/v1/d/{phone}/from/{pc}/ctl
  publish: (topic: string, payload: string) => void;
  now: () => number;
};

/** The simulated PC's "things that always ask you" (only a few samples; the real list is on the PC side) */
const FAKE_BASELINE: { re: RegExp; label: string }[] = [
  { re: /\bgit\s+push\b.*(--force\b|\s-f\b|--force-with-lease)/, label: 'Force push (git push --force)' },
  { re: /\brm\s+-\w*[rR]\w*\s/, label: 'Delete a whole folder (rm -r)' },
  { re: /\bsudo\b/, label: 'Use administrator rights (sudo)' },
  { re: /\bgit\s+reset\s+--hard\b/, label: 'Discard local changes (git reset --hard)' },
  { re: /\b(curl|wget)\b/, label: 'Go online' },
];

export class FakePc {
  private o: FakePcOptions;
  private inbox = new Inbox();
  version = 1;
  /** The ledger's code name: changes every time the simulated PC starts. */
  epoch = Math.random().toString(36).slice(2, 10);
  computer: Computer = { label: 'Dev computer', quota: { h5: { pct: 62, reset_at: new Date(Date.now() + 3 * 3600e3).toISOString() }, d7: null }, today_tokens: 1_200_000,
    // The model-picker list: the four samples shown on screen; wording is given per language (the real PC takes it from the price-list file on the website)
    models: [
      { id: 'opus', model: 'claude-opus-5-5', label: 'Opus 5.5', price_ratio: 1, default_effort: 'medium' },
      { id: 'sonnet', model: 'claude-sonnet-5-5', label: 'Sonnet 5.5', price_ratio: 0.5, default_effort: 'medium' },
      { id: 'haiku', model: 'claude-haiku-5-5', label: 'Haiku 5.5', price_ratio: 0.025, default_effort: 'medium', tag: { 'zh-CN': '最快', en: 'Fastest' } }, // zh-ok zh-CN language-pack sample
      { id: 'fable', model: 'claude-fable-5-2', label: 'Fable 5.2', price_ratio: 2, default_effort: 'high', tag: { 'zh-CN': '最强', en: 'Most capable' } }, // zh-ok zh-CN language-pack sample
    ],
  };
  cards: Card[] = [];
  tasks: Task[] = [];
  projects: Project[] = [];
  daily: DailyBatch | null = null;
  /** Daily actions received (records "never again" etc. by stable_key). */
  dailyLog: { action: string; stable_key: string }[] = [];
  /** These projects were never trusted on the PC, so a new task replies not_trusted. */
  untrusted = new Set<string>();
  /** Task details (a task with none gets a copy with only task_id). */
  details = new Map<string, TaskDetail>();
  /** Instructions received and executed (tests use it to check "executed only once"). */
  executed: any[] = [];
  /** Added later: the changes page, action log, auto decisions, what you did that day. */
  diffs = new Map<string, TaskDiff>();
  /** Previews of images pasted in the conversation (task.image): image id -> base64. */
  images = new Map<string, string>();
  log: LogItem[] = [];
  auto: AutoState = { enabled: true, today: { allowed: 0, denied: 0 }, items: [] };
  recap: DailyRecap | null = null;
  /** Rules added from the phone (auto.rule.add), one set per project */
  rules: { project_id: string; kind: 'allow' | 'deny'; pattern: string }[] = [];
  /** Which sample set to reply with for usage (schema 2) (fakeUsage.ts); when schema1 is true it replies in the old format (the phone must not crash) */
  usageKind: FakeUsageKind = 'study';
  usageSchema1 = false;
  /** Sending files: how to fetch a chunk (in the dev script it connects to the account service's GET /v1/blobs); with none it replies failed. */
  fetchBlob?: (blobId: string, index: number) => Promise<Uint8Array | null>;
  saveFile?: (name: string, data: Uint8Array) => string;
  /** Model picking: after receiving these aliases it reports "cannot be used" (model_failed), simulating MS4. */
  failModels = new Set<string>();
  /** What was answered on the phone for the questions sent back to the window (task.window answer) */
  windowAnswers: { card_id: string; choice: string; reason?: string }[] = [];
  /** Simulated drop: when true received messages are dropped outright and not confirmed. */
  deaf = false;
  /** For walkthroughs: "stop" always replies failed (cannot stop), to see the red text on the phone (stopfail / stopok in demo-pc) */
  stopFails = false;
  /** For troubleshooting: the handling result of each received message. */
  trace?: (event: string, detail: string) => void;
  /** New task with files: msg_id of task.new -> files being waited for; the task opens only once all arrive (or after 60 seconds) */
  private newWaiting = new Map<string, { msg: any; envId: string; sentAt: number; files: { file_id: string; name: string; mime: string; size: number }[]; got: Map<string, { reqId: string; path: string | null }>; timer?: ReturnType<typeof setTimeout> }>();
  /** New tasks with files that have already opened: msg_id of task.new -> task id (late files are given to it as ordinary files) */
  private newStarted = new Map<string, string>();
  /** How long, while the simulated window is busy, a file the phone sent waits before being "handed to the window" (ms); 0: hand over at once, no queued reply (old tests unchanged) */
  fileTurnMs = 0;

  constructor(o: FakePcOptions) {
    this.o = o;
  }

  private send(payload: Record<string, unknown>, ttlMs = 3600_000) {
    const now = this.o.now();
    const env = sealMessage(this.o.me, this.o.phone, { schema: 1, device_id: this.o.me.id, created_at: new Date(now).toISOString(), ...payload }, { now, ttlMs });
    this.o.publish(this.o.topicToPhone, JSON.stringify(env));
    return env.msg_id;
  }

  private addNote(taskId: string, n: Extract<DetailMessage, { who: 'note' }>) {
    const d = this.details.get(taskId) ?? { task_id: taskId };
    this.details.set(taskId, { ...d, messages: [...(d.messages ?? []), n] });
  }

  /** Earlier conversation the PC remembers but the detail does not carry (asked for page by page when the phone scrolls up) */
  history = new Map<string, DetailMessage[]>();

  /** For phones that understand increments, how far they have seen of each item: the sequence number and the copy last sent. */
  private views = new Map<string, { seq: number; sent: TaskDetail | null }>();

  /** The detail changed (or the phone asked): old phones get the whole copy; ones that understand increments get only what changed, and when asked with no change they still get an empty one. */
  sendDetail(taskId: string, asked = false) {
    const now: TaskDetail = JSON.parse(JSON.stringify({ ...(this.details.get(taskId) ?? {}), task_id: taskId }));
    const v = this.views.get(taskId);
    if (!v) {
      this.send({ type: 'task.detail', ...now });
      return;
    }
    const seq = v.seq + 1;
    if (v.sent) {
      const delta = detailAppend(v.sent, now);
      if (!asked && Object.keys(delta).length === 0) return;
      this.send({ type: 'task.detail.append', task_id: taskId, base: v.seq, seq, ...delta });
    } else this.send({ type: 'task.detail', ...now, seq });
    v.seq = seq;
    v.sent = now;
  }

  /** The state of "Think again", sent together with the daily sync */
  againState: { thinking_since: string | null; last: { outcome: string; added: number; at: string } | null } | null = null;
  /** How long "Think again" thinks and which items it comes up with (changed in the image-generation tool) */
  againMs = 3000;
  againExtra: Record<string, unknown>[] = [
    { title: 'Add offline retry to the checkout page', why: 'Yesterday both windows got stuck on the checkout page, with three request timeouts in the logs.', project: 'shop-web', kind: 'do' },
    { title: 'Go over the wording of push notifications', why: 'Push integration is done, but the wording is still temporary.', project: 'mobile-app', kind: 'do' },
  ];
  /** The original brief of a background helper and the result it handed back (for image generation) */
  bgBrief = 'Check the 9 items in the improvement list docs/improvements.md one by one: for each, find the matching places in the spec docs, the web pages, and the phone code, and see whether anything was missed, changed the wrong way, or caused other problems. Read only, change nothing, and finish with a table: which item, where, what the problem is, how to fix it.';
  bgReport = 'The general direction of all 9 items matches. 3 places need follow-up:\n\n1. The web settings page still uses the old wording.\n2. The "reminders off" line in the help docs was not changed.\n3. The "go publish" line in the spec doc was not struck out.';
  private syncSeq = 0;
  sendSyncState() {
    this.syncSeq += 1;
    this.send({ type: 'daily.sync.state', sync_id: `s${this.syncSeq}`, parts: 1, part: 1, as_of_revision: this.daily?.revision ?? 0, never: [], ignored_today: [], revisit: [], later: [], done: [], habits: [], ...(this.againState ? { again: this.againState } : {}) });
  }

  sendDaily() {
    if (this.daily) this.send({ type: 'daily.batch', ...this.daily });
    if (this.recap) this.send({ type: 'daily.recap', ...this.recap });
  }

  private note(kind: string, msg: any, extra: Partial<LogItem> = {}) {
    const t = this.tasks.find((x) => x.id === msg.task_id);
    this.log.unshift({ at: new Date(this.o.now()).toISOString(), kind, device: 'Phone in the simulator', task_id: t?.id, task_name: t?.name, ...extra });
  }

  private result(type: string, reqId: string, outcome: string, extra: Record<string, unknown> = {}) {
    this.send({ type, req_msg_id: reqId, outcome, ...extra });
  }

  heartbeat() {
    this.send({ type: 'pc.heartbeat' }, 30_000);
  }

  snapshot() {
    this.send({ type: 'ledger.snapshot', epoch: this.epoch, version: this.version, computer: this.computer, cards: this.cards, tasks: this.tasks, projects: this.projects });
  }

  private patch(ops: Op[]) {
    const base = this.version;
    this.version += 1;
    this.send({ type: 'ledger.patch', epoch: this.epoch, base_version: base, version: this.version, ops });
  }

  addCard(c: Card) {
    this.cards.push(c);
    this.patch([{ op: 'upsert', coll: 'cards', item: c }]);
  }

  upsertTask(t: Task) {
    const i = this.tasks.findIndex((x) => x.id === t.id);
    if (i < 0) this.tasks.push(t);
    else this.tasks[i] = t;
    this.patch([{ op: 'upsert', coll: 'tasks', item: t }]);
  }

  removeCard(id: string, reason: RemoveReason) {
    this.cards = this.cards.filter((c) => c.id !== id);
    this.patch([{ op: 'remove', coll: 'cards', id, reason }]);
  }

  /** The user answered first on the PC. */
  answerOnPc(cardId: string) {
    this.removeCard(cardId, 'answered_on_pc');
  }

  /** Send an increment without updating its own version (simulates the phone missing one). */
  skipVersion() {
    this.version += 1;
  }

  receive(_topic: string, raw: string) {
    if (this.deaf) return;
    let env;
    let msg: any;
    try {
      env = parseEnvelope(raw);
      msg = openMessage(this.o.me, this.o.myAgreePub, this.o.phone, env);
    } catch (e: any) {
      this.trace?.('drop', `${e?.code ?? e} len=${raw.length}`);
      return;
    }
    const verdict = this.inbox.accept({ id: env.msg_id, sentAt: env.sent_at, expiresAt: env.expires_at, body: '' }, this.o.now());
    this.trace?.('rx', `${msg.type} ${env.msg_id.slice(0, 8)} age=${this.o.now() - env.sent_at}ms ${msg.type === 'msg.ack' ? '' : verdict}`);
    if (msg.type === 'msg.ack') return;
    if (verdict === 'expired') return;
    // Record first (here the inbox records the id), then confirm
    this.send({ type: 'msg.ack', ack_of: env.msg_id }, 60_000);
    if (verdict === 'duplicate') return;
    this.executed.push(msg);
    switch (msg.type) {
      case 'ledger.sync.request':
        this.snapshot();
        this.sendDaily();
        return;
      case 'daily.action': {
        // A tap on an old batch is matched to the current batch by stable_key (same as the real PC).
        const known =
          this.daily?.batch_id === msg.batch_id ||
          (this.daily?.suggestions ?? []).some((x: { stable_key?: string }) => x.stable_key === msg.stable_key);
        let detail: Record<string, unknown> | undefined;
        if (known && msg.action === 'start') {
          const id = `t_${env.msg_id.slice(0, 8)}`;
          const proj = this.projects.find((p) => p.id === msg.project_key);
          this.details.set(id, { task_id: id, started_at: new Date(this.o.now()).toISOString(), messages: [{ who: 'you', via: 'phone', text: String(msg.start_text ?? ''), at: new Date(this.o.now()).toISOString() }], earlier: 0 });
          const win = `w_${env.msg_id.slice(0, 8)}`;
          // "Start" sent from the new-task compose page carries options (task)
          const o = msg.task ?? {};
          const away = null; // ordinary auto has no time limit
          this.upsertTask({ id, name: String(msg.start_text ?? '').slice(0, 30), project: proj?.name ?? 'couchship', stage: 'doing', busy: true, window: 'open', tier: o.tier ?? 'ask', away_until: away, last_activity: new Date(this.o.now()).toISOString(), windows: [win] });
          // Same as the real PC side: the result gives a window id, and the phone matches it to the task in the ledger itself
          detail = { task_ref: { window: win } };
        }
        if (known) this.dailyLog.push({ action: msg.action, stable_key: msg.stable_key });
        this.send({ type: 'daily.action.result', action_id: msg.action_id, outcome: known ? 'applied' : 'unknown_item', detail });
        return;
      }
      case 'card.answer': {
        const card = this.cards.find((c) => c.id === msg.card_id);
        if (card) {
          this.removeCard(msg.card_id, 'answered_on_phone');
          this.note(card.kind === 'merge' ? 'merge' : card.kind === 'release' ? 'release' : 'answer', { task_id: card.task_id }, { text: msg.reason ? `${msg.choice}: ${msg.reason}` : msg.choice });
          // Simulated window: tapping a merge card merges; a rejected plan is revised and handed in again
          const t = this.tasks.find((x) => x.id === card.task_id);
          if (card.kind === 'merge' && t) this.upsertTask({ ...t, stage: 'merged', merged_at: new Date(this.o.now()).toISOString(), commits: 0 });
          if (card.kind === 'plan' && msg.choice === 'reject') {
            setTimeout(() => this.addCard({ ...card, id: `${card.id}r`, since: new Date(this.o.now()).toISOString(), text: `${(card as any).text ?? ''}\n(Revised per your feedback: ${msg.reason ?? ''})` } as Card), 3000);
          }
          if (msg.choice === 'allow_edits' && t) this.details.set(t.id, { ...(this.details.get(t.id) ?? { task_id: t.id }) });
        }
        this.send({ type: 'card.answer.result', card_id: msg.card_id, answer_msg_id: env.msg_id, outcome: card ? 'applied' : 'handled_on_pc' });
        return;
      }
      case 'task.verify': {
        const t = this.tasks.find((x) => x.id === msg.task_id);
        if (t) this.upsertTask({ ...t, stage: msg.undo ? 'released' : 'verified', verified_at: msg.undo ? null : new Date(this.o.now()).toISOString() });
        this.note('verify', msg, { text: msg.undo ? 'undo' : '' });
        this.result('task.verify.result', env.msg_id, t ? 'applied' : 'failed');
        return;
      }
      case 'card.later': {
        const c = this.cards.find((x) => x.id === msg.card_id);
        if (c) this.patch([{ op: 'upsert', coll: 'cards', item: { ...c, later: msg.later ? true : undefined } as Card }]);
        if (c) this.cards = this.cards.map((x) => (x.id === msg.card_id ? ({ ...x, later: msg.later ? true : undefined } as Card) : x));
        return;
      }
      case 'card.ignore': {
        // Ignoring from "Handle later": only mark it, the card stays open
        const c = this.cards.find((x) => x.id === msg.card_id);
        if (c) this.patch([{ op: 'upsert', coll: 'cards', item: { ...c, ignored: msg.ignored ? true : undefined } as Card }]);
        if (c) this.cards = this.cards.map((x) => (x.id === msg.card_id ? ({ ...x, ignored: msg.ignored ? true : undefined } as Card) : x));
        return;
      }
      case 'task.hide': {
        const t = this.tasks.find((x) => x.id === msg.task_id);
        if (!t) return this.result('task.hide.result', env.msg_id, 'unknown_task');
        this.upsertTask({ ...t, hidden: !!msg.hidden });
        this.result('task.hide.result', env.msg_id, 'applied');
        return;
      }
      case 'task.seen': {
        // Seen: one item, or all when all
        if (msg.all) {
          for (const t of this.tasks.filter((x) => x.unseen)) this.upsertTask({ ...t, unseen: false });
          return this.result('task.seen.result', env.msg_id, 'applied');
        }
        const t = this.tasks.find((x) => x.id === msg.task_id);
        if (!t) return this.result('task.seen.result', env.msg_id, 'unknown_task');
        if (t.unseen) this.upsertTask({ ...t, unseen: false });
        this.result('task.seen.result', env.msg_id, 'applied');
        return;
      }
      case 'task.pin': {
        const t = this.tasks.find((x) => x.id === msg.task_id);
        if (!t) return this.result('task.pin.result', env.msg_id, 'unknown_task');
        this.upsertTask({ ...t, pinned: !!msg.pinned });
        this.result('task.pin.result', env.msg_id, 'applied');
        return;
      }
      case 'project.archive': {
        if (!this.tasks.some((x) => x.project === msg.project)) return this.result('project.archive.result', env.msg_id, 'unknown_project');
        const names = (this.computer.archived_projects ?? []).filter((x) => x !== msg.project);
        this.computer = { ...this.computer, archived_projects: msg.archived ? [...names, msg.project] : names };
        this.patch([{ op: 'set', coll: 'computer', item: this.computer }]);
        this.result('project.archive.result', env.msg_id, 'applied');
        return;
      }
      case 'task.tier': {
        const t = this.tasks.find((x) => x.id === msg.task_id);
        if (!t) return this.result('task.tier.result', env.msg_id, 'failed');
        if (t.tier === 'official') return this.result('task.tier.result', env.msg_id, 'official_locked');
        const away = null; // ordinary auto has no time limit
        this.upsertTask({ ...t, tier: msg.tier, away_until: away });
        this.note('tier', msg, { text: msg.tier });
        this.result('task.tier.result', env.msg_id, 'applied');
        return;
      }
      case 'task.model': {
        // Model and thinking depth: on receipt change "currently using" in the ledger, reply applied with the new values; one outside the list replies unknown_model
        const t = this.tasks.find((x) => x.id === msg.task_id);
        if (!t) return this.result('task.model.result', env.msg_id, 'failed', { message: 'Task not found' });
        const models = this.computer.models ?? [];
        const m = msg.model ? models.find((x) => x.id === msg.model) : undefined;
        if (msg.model && !m) return this.result('task.model.result', env.msg_id, 'unknown_model');
        if (msg.effort && !['low', 'medium', 'high', 'xhigh', 'max'].includes(msg.effort)) return this.result('task.model.result', env.msg_id, 'bad_effort');
        const at = new Date(this.o.now()).toISOString();
        const next = { ...t, ...(m ? { model: m.model ?? m.id, model_label: m.label } : {}), ...(msg.effort ? { effort: msg.effort } : {}), model_by: 'phone' as const, model_at: at };
        // Simulate "this account cannot use it": a model in fail_models immediately reports model_failed after being accepted, and the ledger reverts to the original
        if (m && this.failModels.has(m.id)) {
          this.upsertTask({ ...t, model_failed: { model: m.model, model_label: m.label, reason: 'This account cannot use this model', at } });
          this.addNote(t.id, { who: 'note', kind: 'model', outcome: 'failed', model_label: m.label, prev_label: t.model_label ?? undefined, prev_effort: t.effort ?? undefined, reason: 'This account cannot use this model', at });
          return this.result('task.model.result', env.msg_id, 'applied', { model: m.model, model_label: m.label, effort: next.effort });
        }
        this.upsertTask(next);
        this.addNote(t.id, { who: 'note', kind: 'model', outcome: 'applied', model_label: next.model_label ?? undefined, effort: next.effort ?? undefined, at });
        this.note('model', msg, { text: [next.model_label, next.effort].filter(Boolean).join(' · ') });
        return this.result('task.model.result', env.msg_id, 'applied', { model: next.model, model_label: next.model_label, effort: next.effort });
      }
      case 'task.fork': {
        const t = this.tasks.find((x) => x.id === msg.task_id);
        if (!t) return this.result('task.fork.result', env.msg_id, 'failed', { message: 'Task not found' });
        const id = `t_${env.msg_id.slice(0, 8)}`;
        const prev = this.details.get(t.id);
        const at = new Date(this.o.now()).toISOString();
        this.details.set(id, { task_id: id, started_at: at, messages: [...(prev?.messages ?? []), { who: 'you', via: 'phone', text: String(msg.text), at }], earlier: prev?.earlier ?? 0 });
        // The forked copy keeps the original tier (official auto goes back to ask each time)
        this.upsertTask({ ...t, id, name: `${t.name} (forked copy)`, window: 'open', busy: true, tier: t.tier === 'official' ? 'ask' : t.tier, last_activity: at, windows: [`w_${id}`] });
        this.note('fork', msg, { text: String(msg.text) });
        this.result('task.fork.result', env.msg_id, 'started', { task_id: id });
        return;
      }
      case 'task.image.request': {
        const data = this.images.get(msg.image_id);
        this.send({ type: 'task.image', task_id: msg.task_id, image_id: msg.image_id, ...(data ? { outcome: 'ok', mime: 'image/jpeg', data } : { outcome: 'missing' }) });
        return;
      }
      case 'task.diff.request':
        this.send({ type: 'task.diff', ...(this.diffs.get(msg.task_id) ?? { files: [] }), task_id: msg.task_id });
        return;
      case 'log.request':
        this.send({ type: 'log', items: this.log.slice(0, 200) });
        return;
      case 'usage.request': {
        // Last 2 weeks, since install: the simulated PC uses the last-30-days numbers, and last 2 weeks keeps only the last 14 days of bars
        const asked = msg.range === 'month' || msg.range === 'fortnight' || msg.range === 'all' ? msg.range : 'week';
        const range = asked === 'week' ? 'week' : 'month';
        if (this.usageSchema1) {
          const u = fakeUsage(this.usageKind, this.o.now(), range) as any;
          const total = (t: any) => (t ? t.in + t.out + t.cr + t.cw : 0);
          this.send({
            type: 'usage', schema: 1, range, since_install: u.since_install,
            days: u.days.map((d: any) => ({ day: d.day, tokens: total(d.tok), cost: null })),
            by_project: u.by_project.map((x: any) => ({ project: x.project, tokens: total(x.tok), cost: null })),
            by_task: u.by_task.map((x: any) => ({ task_id: x.task_id, name: x.name, tokens: total(x.tok), cost: null })),
            by_model: (u.by_model ?? []).map((x: any) => ({ model: x.model, label: x.model, tokens: total(x.tok), cost: null })),
            cost_currency: 'USD',
          });
        } else {
          const { type: _t, schema: _s, ...body } = fakeUsage(this.usageKind, this.o.now(), range, typeof msg.task_id === 'string' ? msg.task_id : null) as any;
          if (asked === 'fortnight' && Array.isArray(body.days)) body.days = body.days.slice(-14);
          this.send({ type: 'usage', schema: 2, ...body, range: asked });
        }
        return;
      }
      case 'auto.request':
        this.send({ type: 'auto.state', ...this.auto });
        return;
      case 'auto.switch':
        this.auto = { ...this.auto, enabled: !!msg.enabled };
        // Master switch off: tasks on ordinary auto are all treated as ask each time
        if (!msg.enabled) for (const t of this.tasks.filter((x) => x.tier === 'auto')) this.upsertTask({ ...t, tier: 'ask', away_until: null });
        this.result('auto.result', env.msg_id, 'applied');
        this.send({ type: 'auto.state', ...this.auto });
        return;
      case 'auto.rule.add': {
        // An approve rule first checks "things that always ask you"; on a hit it is not saved and replies hits_baseline with the rule that matched. The simulated PC has only a few as samples
        const pattern = typeof msg.pattern === 'string' ? msg.pattern.trim() : '';
        if (!this.projects.some((p) => p.id === msg.project_id) || !pattern || (msg.kind !== 'allow' && msg.kind !== 'deny')) return this.result('auto.result', env.msg_id, 'failed');
        if (msg.kind === 'allow') {
          const hit = FAKE_BASELINE.find((b) => b.re.test(pattern));
          if (hit) return this.result('auto.result', env.msg_id, 'hits_baseline', { rule: hit.label });
        }
        this.rules.push({ project_id: msg.project_id, kind: msg.kind, pattern });
        this.result('auto.result', env.msg_id, 'applied');
        this.send({ type: 'auto.state', ...this.auto });
        return;
      }
      case 'auto.rule.revoke': {
        const it = this.auto.items.find((x) => x.rule_id === msg.rule_id);
        if (it?.locked) return this.result('auto.result', env.msg_id, 'locked');
        this.auto = { ...this.auto, items: [{ id: `a_${env.msg_id.slice(0, 6)}`, at: new Date(this.o.now()).toISOString(), verdict: 'deny', command: it?.command ?? '', rule_label: `Revoked: ${it?.rule_label ?? msg.rule_id}`, locked: true }, ...this.auto.items.map((x) => (x.rule_id === msg.rule_id ? { ...x, rule_id: undefined } : x))] };
        this.result('auto.result', env.msg_id, it ? 'applied' : 'failed');
        this.send({ type: 'auto.state', ...this.auto });
        return;
      }
      case 'task.file': {
        void this.receiveFile(msg, env.msg_id, env.sent_at);
        return;
      }
      case 'task.background.detail': {
        // Detail of one background item: an id containing done is treated as finished and the result is handed back
        const t = this.tasks.find((x) => x.id === msg.task_id);
        const it = t?.background?.items?.find((x) => x.id === msg.bg_id);
        const done = String(msg.bg_id).includes('done');
        const at = new Date(this.o.now() - 4 * 60_000).toISOString();
        this.send({
          type: 'task.background.detail', task_id: msg.task_id, bg_id: msg.bg_id, kind: it?.kind ?? 'subagent', what: it?.what ?? null, since: it?.since ?? at,
          running: !done, brief: this.bgBrief, counts: { read: 12, search: 4, command: 3 },
          now: done ? null : { kind: 'read', what: 'docs/improvements.md', at: new Date(this.o.now() - 5000).toISOString() },
          report: done ? this.bgReport : null, status: done ? 'completed' : null, done_at: done ? new Date(this.o.now()).toISOString() : null,
        });
        return;
      }
      case 'daily.again':
      case 'daily.turn_on': {
        // "Think again": say thinking at once, then after a while add two new ones and say how many were added
        this.send({ type: 'daily.action.result', action_id: msg.action_id, outcome: 'ok' });
        this.againState = { thinking_since: new Date(this.o.now()).toISOString(), last: this.againState?.last ?? null };
        this.sendSyncState();
        setTimeout(() => {
          if (this.daily) {
            const extra = this.againExtra.map((x, i) => ({ ...x, item_id: `again_${this.daily!.revision}_${i}`, stable_key: `again_${this.daily!.revision}_${i}` }));
            this.daily = { ...this.daily, revision: this.daily.revision + 1, suggestions: [...extra, ...this.daily.suggestions] } as DailyBatch;
            this.sendDaily();
          }
          this.againState = { thinking_since: null, last: { outcome: this.againExtra.length ? 'added' : 'nothing_new', added: this.againExtra.length, at: new Date(this.o.now()).toISOString() } };
          this.sendSyncState();
        }, this.againMs);
        return;
      }
      case 'task.detail.before': {
        // Scrolling up for an earlier page: the latest 40 lines older than before, and a count for what is earlier still
        const all = [...(this.history.get(msg.task_id) ?? []), ...(this.details.get(msg.task_id)?.messages ?? [])].filter((m) => m.at < String(msg.before));
        const page = all.slice(-40);
        this.send({ type: 'task.detail.page', task_id: msg.task_id, before: msg.before, messages: page, steps: [], commands: [], earlier: all.length - page.length });
        return;
      }
      case 'task.detail.request': {
        if (msg.append !== true) {
          this.views.delete(msg.task_id);
          this.sendDetail(msg.task_id);
          return;
        }
        const v = this.views.get(msg.task_id) ?? { seq: 0, sent: null };
        if (msg.seq !== v.seq) v.sent = null;
        this.views.set(msg.task_id, v);
        this.sendDetail(msg.task_id, true);
        return;
      }
      case 'task.window': {
        // The three buttons on the "waiting for you in the window" card: not_waiting if no longer waiting; "Ignore for now" records later; stopping is only for a background window
        const t = this.tasks.find((x) => x.id === msg.task_id);
        const iw = t?.in_window;
        const reply = (outcome: string) => this.send({ type: 'task.window.result', req_msg_id: env.msg_id, task_id: msg.task_id, action: msg.action, outcome });
        if (msg.action === 'unlater' && t && iw) return (this.upsertTask({ ...t, in_window: { ...iw, later: undefined } }), reply('applied'));
        // Answering from the phone the question sent back to the window: once answered the window continues, and this question is gone
        if (msg.action === 'answer') {
          if (!t || !iw?.card || iw.card.id !== msg.card_id) return reply('not_waiting');
          if (!iw.can_answer) return reply('cannot');
          this.windowAnswers.push({ card_id: msg.card_id, choice: msg.choice, reason: msg.reason });
          this.upsertTask({ ...t, busy: true, in_window: null, waiting_in_window: false });
          return reply('applied');
        }
        if (!t || !iw || iw.later) return reply('not_waiting');
        if ((msg.action === 'open' && !iw.can_open) || (msg.action === 'stop' && !iw.can_stop)) return reply('cannot');
        if (msg.action === 'later') this.upsertTask({ ...t, in_window: { ...iw, later: true } });
        if (msg.action === 'stop') this.upsertTask({ ...t, busy: false, in_window: null, waiting_in_window: false });
        return reply('applied');
      }
      case 'task.stop': {
        const t = this.tasks.find((x) => x.id === msg.task_id);
        if (this.stopFails && t && t.busy) {
          this.send({ type: 'task.stop.result', task_id: msg.task_id, stop_msg_id: env.msg_id, outcome: 'failed', message: 'a background command did not exit' });
          return;
        }
        const outcome = t && t.busy ? 'stopped' : 'not_running';
        if (t && t.busy) {
          this.upsertTask({ ...t, busy: false, last_activity: new Date(this.o.now()).toISOString() });
          const d = this.details.get(t.id);
          if (d) this.details.set(t.id, { ...d, running: [], turn_done_at: new Date(this.o.now()).toISOString() });
        }
        this.send({ type: 'task.stop.result', task_id: msg.task_id, stop_msg_id: env.msg_id, outcome });
        this.sendDetail(msg.task_id);
        return;
      }
      case 'task.say': {
        const t = this.tasks.find((x) => x.id === msg.task_id);
        // Window not open: it is called back only with resume (the user tapped "Continue in the background")
        const closed = t && (t.window === 'closed' || t.window === 'collapsed');
        const outcome = !t ? 'window_closed' : t.window === 'stopped' ? 'window_stopped' : closed && !msg.resume ? 'window_closed' : 'delivered';
        if (t && closed && msg.resume) this.upsertTask({ ...t, window: 'open', busy: true, last_activity: new Date(this.o.now()).toISOString() });
        this.send({ type: 'task.say.result', task_id: msg.task_id, say_msg_id: env.msg_id, outcome });
        // Voice-transcribed text: what goes to the window is as is, and the action log and conversation mark input: "voice"
        const voice = msg.input === 'voice' ? ({ input: 'voice' } as const) : {};
        if (outcome === 'delivered') this.note('say', msg, { text: String(msg.text), delivered: true, ...voice });
        if (outcome === 'delivered') {
          const d: TaskDetail = this.details.get(msg.task_id) ?? { task_id: msg.task_id };
          const at = new Date(this.o.now()).toISOString();
          this.details.set(msg.task_id, { ...d, messages: [...(d.messages ?? []), { who: 'you', via: 'phone', text: String(msg.text), at, sent_at: new Date(env.sent_at).toISOString(), ...voice }] });
          this.sendDetail(msg.task_id);
        }
        // The simulated window merges following "merge X into Y": the task goes to merged
        if (t && outcome === 'delivered' && /合并到|^Merge /.test(String(msg.text))) { // zh-ok the phone in Chinese sends "合并到 …"
          this.upsertTask({ ...t, stage: 'merged', merged_at: new Date(this.o.now()).toISOString(), commits: 0 });
        }
        return;
      }
      case 'task.new': {
        if (this.untrusted.has(msg.project_id)) {
          this.send({ type: 'task.new.result', new_msg_id: env.msg_id, outcome: 'not_trusted' });
          return;
        }
        // With files: open only once all arrive, and open anyway after 60 seconds
        if (Array.isArray(msg.files) && msg.files.length) {
          const w = { msg, envId: env.msg_id, sentAt: env.sent_at, files: msg.files, got: new Map<string, { reqId: string; path: string | null }>() } as any;
          w.timer = setTimeout(() => this.startNew(env.msg_id), 60_000);
          this.newWaiting.set(env.msg_id, w);
          return;
        }
        this.startTask(msg, env.msg_id, env.sent_at, []);
        return;
      }
    }
  }

  /** New task with files: open once all have arrived */
  private startNew(newId: string) {
    const w = this.newWaiting.get(newId);
    if (!w) return;
    this.newWaiting.delete(newId);
    if (w.timer) clearTimeout(w.timer);
    const files = w.files.map((f) => ({ ...f, ...(w.got.get(f.file_id) ?? { reqId: '', path: null }) }));
    this.startTask(w.msg, w.envId, w.sentAt, files);
  }

  /** Open a task. files: the files that came with it; those with path null did not arrive. */
  private startTask(msg: any, envId: string, sentAt: number, files: { file_id: string; name: string; mime: string; size: number; reqId: string; path: string | null }[]) {
    const env = { msg_id: envId, sent_at: sentAt };
    {
        const id = `t_${env.msg_id.slice(0, 8)}`;
        const proj = this.projects.find((p) => p.id === msg.project_id);
        const voiceNew = msg.input === 'voice' ? ({ input: 'voice' } as const) : {};
        // Images show as thumbnails, other files by name; ones that did not arrive are in files_missing
        const pics = files.filter((f) => f.path && f.mime.startsWith('image/')).map((f) => ({ id: `im_p${f.reqId.toLowerCase()}`, name: f.name }));
        const others = files.filter((f) => !f.path || !f.mime.startsWith('image/')).map((f) => f.name);
        const extra = { ...(pics.length ? { images: pics } : {}), ...(others.length ? { attachments: others } : {}) };
        this.details.set(id, { task_id: id, started_at: new Date(this.o.now()).toISOString(), messages: [{ who: 'you', via: 'phone', text: String(msg.text), at: new Date(this.o.now()).toISOString(), sent_at: new Date(env.sent_at).toISOString(), ...voiceNew, ...extra } as DetailMessage], earlier: 0 });
        const away = null; // ordinary auto has no time limit
        const nm = msg.model ? (this.computer.models ?? []).find((x) => x.id === msg.model) : undefined;
        if (msg.model && !nm) return void this.send({ type: 'task.new.result', new_msg_id: env.msg_id, outcome: 'unknown_model' });
        const picked = nm || msg.effort ? { ...(nm ? { model: nm.model ?? nm.id, model_label: nm.label } : {}), ...(msg.effort ? { effort: msg.effort } : {}), model_by: 'phone' as const } : {};
        this.upsertTask({ id, name: String(msg.text).slice(0, 30), project: proj?.name ?? msg.project_id, stage: 'doing', busy: true, window: 'open', tier: msg.tier, away_until: away, last_activity: new Date(this.o.now()).toISOString(), ...picked });
        this.note('new', { task_id: id }, { text: String(msg.text), ...voiceNew });
        for (const f of files) if (f.path && f.reqId) this.result('task.file.result', f.reqId, 'saved', { path: f.path });
        const missing = files.filter((f) => !f.path).map((f) => f.file_id);
        this.newStarted.set(env.msg_id, id);
        this.send({ type: 'task.new.result', new_msg_id: env.msg_id, outcome: 'started', task_id: id, ...(missing.length ? { files_missing: missing } : {}) });
    }
  }

  /** Receive a file: fetch by chunk, decrypt, check the hash, put into the inbox folder. */
  private async receiveFile(msg: any, reqId: string, sentAt = this.o.now()) {
    // Files of a new task: record them as received, and reply saved together when the task opens; ones not received properly still reply failed, and the task no longer waits for them
    const newId = typeof msg.new_msg_id === 'string' ? msg.new_msg_id : null;
    if (newId && this.newStarted.has(newId)) msg = { ...msg, task_id: this.newStarted.get(newId) };
    const waiting = newId ? this.newWaiting.get(newId) : undefined;
    const fail = (outcome: string, extra: Record<string, unknown> = {}) => {
      this.result('task.file.result', reqId, outcome, extra);
      if (waiting) this.newFileDone(newId!, String(msg.file_id ?? ''), reqId, null);
    };
    if (!this.fetchBlob) return fail('failed', { message: 'The simulated PC is not connected to chunk storage' });
    if (msg.size > MAX_FILE) return fail('too_large');
    const key = b64decode(msg.key);
    const parts: Uint8Array[] = [];
    for (let i = 0; i < msg.parts; i++) {
      const sealed = await this.fetchBlob(msg.blob_id, i);
      if (!sealed) return fail('missing_part', { message: `Part ${i + 1}` });
      try {
        parts.push(openBlobPart(key, msg.blob_id, i, sealed));
      } catch {
        return fail('bad_hash', { message: `Part ${i + 1} cannot be decrypted` });
      }
    }
    const all = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    let o = 0;
    for (const p of parts) all.set(p, o), (o += p.length);
    const hex = Array.from(sha256(all), (b) => b.toString(16).padStart(2, '0')).join('');
    if (hex !== msg.sha256) return fail('bad_hash');
    const path = this.saveFile ? this.saveFile(String(msg.name), all) : `.phone-inbox/${msg.name}`;
    this.note('file', msg, { text: String(msg.name) });
    const mime = String(msg.mime ?? '');
    const imageId = `im_p${reqId.toLowerCase()}`;
    if (mime.startsWith('image/')) this.images.set(imageId, b64(all));
    if (waiting) return this.newFileDone(newId!, String(msg.file_id ?? ''), reqId, path);
    const t = this.tasks.find((x) => x.id === msg.task_id);
    if (!t) return this.result('task.file.result', reqId, 'not_handed', { path, message: "the task's window is not open" });
    // Hand to the window: carries file (the English line the UI does not show to Claude), images also go in images; when the window is busy reply queued first, and saved only once handed in
    const hand = () => {
      this.result('task.file.result', reqId, 'saved', { path });
      const d: TaskDetail = this.details.get(t.id) ?? { task_id: t.id };
      const at = new Date(this.o.now()).toISOString();
      const m = {
        who: 'you',
        via: 'phone',
        text: `I sent a file from my phone: ${path} (${mime}, ${Math.ceil(all.length / 1024)} KB). Please take a look at it.`,
        at,
        sent_at: new Date(sentAt).toISOString(),
        file: { name: String(msg.name), mime, size: all.length },
        ...(mime.startsWith('image/') ? { images: [{ id: imageId, name: String(msg.name) }] } : {}),
      } as DetailMessage;
      this.details.set(t.id, { ...d, messages: [...(d.messages ?? []), m] });
      this.sendDetail(t.id);
    };
    if (t.busy && this.fileTurnMs > 0) {
      this.result('task.file.result', reqId, 'queued', { path });
      setTimeout(hand, this.fileTurnMs);
    } else hand();
  }

  /** A file of a new task was received (path) or will not come (null): open the task once all are settled */
  private newFileDone(newId: string, fileId: string, reqId: string, path: string | null) {
    const w = this.newWaiting.get(newId);
    if (!w) return;
    w.got.set(fileId, { reqId, path });
    if (w.files.every((f) => w.got.has(f.file_id))) this.startNew(newId);
  }
}

/** What changed from old to next, written as in task.detail.append (same as detail_append in the Rust core). */
export function detailAppend(old: TaskDetail, next: TaskDetail): Record<string, unknown> {
  const o = old as Record<string, unknown>;
  const n = next as Record<string, unknown>;
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
  const out: Record<string, unknown> = {};
  for (const k of new Set([...Object.keys(o), ...Object.keys(n)])) {
    if (k === 'task_id' || k === 'seq' || same(o[k], n[k])) continue;
    if (!(k in n) || n[k] === undefined) {
      out[k] = null;
      continue;
    }
    const nl = n[k];
    if (['messages', 'steps', 'commands'].includes(k) && Array.isArray(nl)) {
      const ol: unknown[] = Array.isArray(o[k]) ? (o[k] as unknown[]) : [];
      let drop = nl.length ? ol.findIndex((x) => same(x, nl[0])) : -1;
      if (drop < 0) drop = ol.length;
      let keep = 0;
      while (drop + keep < ol.length && keep < nl.length && same(ol[drop + keep], nl[keep])) keep += 1;
      out[k] = { drop, keep, add: nl.slice(keep) };
    } else out[k] = nl;
  }
  return out;
}
