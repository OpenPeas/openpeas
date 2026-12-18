// A simulated computer for demo screenshots (docs/demo/): the same protocol as dev-fake-pc.ts (FakePc), only the data is replaced by a development scenario that looks really in use,
// and it opens a control port locally so that one command switches the scene while taking screenshots (card kinds, offline, quota, today's status...). Only for demo screenshots; the app does not reference it.
// Usage: node apps/mobile/scripts/demo-pc.ts --cfg dev-relay-demo.local.json [--seconds 7200] [--ctl 8095] [--label "MacBook Pro"]
//   Control: curl http://127.0.0.1:8095/scene/main  (other commands are in commands below)
//   --lang en|zh|ja|ko|fr|es: switch the demo data to that language (for taking multilingual App Store screenshots; the mapping table is in demo-pc-i18n.ts); if omitted it is English (the source text); zh-CN is accepted for zh
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import path from 'node:path';
import { connectMqtt } from '../src/relay/mqttClient.ts';
import { FakePc } from '../src/sync/fakePc.ts';
import { b64decode } from '../src/sync/wire.ts';
import { actionMessage, sign, type Identity } from '../src/pairing/identity.ts';
import type { Card, Task, TaskDetail, DailyBatch } from '../src/sync/ledger.ts';
import { translateDemo, translateLines } from './demo-pc-i18n.ts';

const here = path.dirname(new URL(import.meta.url).pathname);
const arg = (name: string, d: string) => {
  const i = process.argv.indexOf(name);
  return i > 0 ? process.argv[i + 1] : d;
};
const cfg = JSON.parse(readFileSync(path.resolve(here, '..', arg('--cfg', 'dev-relay-demo.local.json')), 'utf8'));
const seconds = Number(arg('--seconds', '7200'));
const CTL = Number(arg('--ctl', '8095'));
const LABEL = arg('--label', 'MacBook Pro');
const PHONE_NAME = arg('--phone-name', 'iPhone');
const API = process.env.PP_API ?? 'http://127.0.0.1:8090';
const LANG = arg('--lang', 'en');
// The name FakePc gives the phone in its activity log (the old Chinese name is accepted too); rewritten to --phone-name
const SIM_PHONE_NAMES = new Set(['Phone in the simulator', '模拟器里的手机']); // zh-ok: the old FakePc name

let online = true;
const iso = (minAgo: number) => new Date(Date.now() - minAgo * 60_000).toISOString();
const isoIn = (minLater: number) => new Date(Date.now() + minLater * 60_000).toISOString();
const dayStr = (offsetDays: number) => {
  const d = new Date(Date.now() + offsetDays * 86400e3);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

let fake: FakePc;
const client = connectMqtt({
  url: cfg.url,
  clientId: `pc-${cfg.pc.id}`, // the relay only accepts computer connection ids starting with pc- (account service dynsec)
  username: cfg.pc.username,
  password: cfg.pc.password,
  clean: true,
  subscribe: [{ topic: cfg.topics.pc_inbox, qos: 1 }],
  onMessage: (t, p) => {
    fake.receive(t, p);
    for (const x of fake.log) if (SIM_PHONE_NAMES.has(x.device)) x.device = PHONE_NAME;
  },
  onStatus: (up) => {
    console.log(up ? 'demo computer: connected to the relay' : 'demo computer: disconnected');
    if (up) fake.snapshot();
  },
  onError: (e) => console.log('demo computer: error', e),
});

fake = new FakePc({
  me: { id: cfg.pc.id, agreePriv: b64decode(cfg.pc.agree_priv) },
  myAgreePub: b64decode(cfg.pc.agree_pub),
  phone: { id: cfg.phone.id, agreePub: b64decode(cfg.phone.agree_pub) },
  topicToPhone: cfg.topics.pc_to_phone + 'ctl',
  publish: (t, p) => {
    if (online) client.publish(t, p);
  },
  now: () => Date.now(),
});
if (process.argv.includes('--trace')) fake.trace = (e, d) => console.log(`demo computer: ${new Date().toISOString().slice(11, 23)} ${e} ${d}`);

// ---------------- Computer and quota ----------------
const models = [
  { id: 'opus', label: 'Opus' },
  { id: 'sonnet', label: 'Sonnet' },
  { id: 'haiku', label: 'Haiku' },
];
function quota(kind: string) {
  const h5reset = isoIn(2 * 60 + 18);
  const d7reset = isoIn(3 * 24 * 60 + 4 * 60);
  if (kind === 'none') return { h5: null, d7: null };
  if (kind === 'low') return { h5: { pct: 14, reset_at: h5reset }, d7: { pct: 41, reset_at: d7reset } };
  if (kind === 'out') return { h5: { pct: 0, reset_at: isoIn(47) }, d7: { pct: 33, reset_at: d7reset } };
  return { h5: { pct: 62, reset_at: h5reset }, d7: { pct: 80, reset_at: d7reset } };
}
fake.computer = { label: LABEL, quota: quota('ok'), today_tokens: 1_240_000, models };

// ---------------- Projects ----------------
fake.projects = [
  { id: 'p1', name: 'shop-api', path: '~/code/shop-api', git: true, exists: true, last_used: iso(2) },
  { id: 'p2', name: 'shop-web', path: '~/code/shop-web', git: true, exists: true, last_used: iso(6) },
  { id: 'p3', name: 'mobile-app', path: '~/code/mobile-app', git: true, exists: true, last_used: iso(25) },
  { id: 'p4', name: 'design-notes', path: '~/notes/design-notes', git: false, exists: true, last_used: iso(60 * 26) },
  { id: 'p5', name: 'infra', path: '~/code/infra', git: true, exists: true, last_used: iso(60 * 24 * 9) },
  { id: 'p6', name: 'legacy-admin', path: '~/old/legacy-admin', git: true, exists: false, last_used: iso(60 * 24 * 40) },
];
fake.projects.splice(4, 0, { id: 'p7', name: 'data-pipeline', path: '~/code/data-pipeline', git: true, exists: true, last_used: iso(60 * 24 * 4) });
fake.untrusted.add('p5'); // infra has never been opened on the computer → "this project cannot be opened yet"
// data-pipeline: simulates "cannot be opened: another reason" (Claude Code on the computer needs to sign in again). FakePc only replies not_trusted, so here that result is rewritten to failed.
const failSet = new Set(['p7']);
let lastAsked = '';
const origHas = fake.untrusted.has.bind(fake.untrusted);
fake.untrusted.has = (id: string) => ((lastAsked = id), origHas(id) || failSet.has(id));
const origSend = (fake as any).send.bind(fake);
(fake as any).send = (p: any, ttl?: number) => {
  if (p.type === 'task.new.result' && p.outcome === 'not_trusted' && failSet.has(lastAsked)) p = { ...p, outcome: 'failed', message: 'Claude Code on the computer has signed out. Run claude once on the computer, sign in again, then send again.' };
  return origSend(translateDemo(p, LANG), ttl);
};

// ---------------- Tasks ----------------
function baseTasks(): Task[] {
  return [
    { id: 't1', name: 'Export orders as CSV', project: 'shop-api', branch: 'export-csv', main_branch: 'main', stage: 'doing', busy: true, window: 'open', tier: 'ask', last_activity: iso(1), uncommitted: 3, windows: ['w1'] },
    { id: 't2', name: 'Dedupe payment webhooks', project: 'shop-api', branch: 'webhook-dedupe', main_branch: 'main', stage: 'doing', busy: true, window: 'open', tier: 'ask', last_activity: iso(2), uncommitted: 1, windows: ['w2'] },
    { id: 't3', name: 'Lazy-load product page images', project: 'shop-web', branch: 'lazy-images', main_branch: 'main', commits: 3, committed_at: iso(38), stage: 'committed', busy: false, window: 'open', tier: 'auto', away_until: isoIn(84), last_activity: iso(4), windows: ['w3'] },
    { id: 't4', name: 'Checkout end-to-end tests', project: 'shop-web', branch: 'checkout-e2e', main_branch: 'main', stage: 'doing', busy: true, window: 'open', tier: 'ask', last_activity: iso(47), last_command: 'pnpm playwright test checkout.spec.ts', windows: ['w4'] },
    { id: 't5', name: 'Add push notifications', project: 'mobile-app', branch: 'push-notifications', main_branch: 'main', stage: 'doing', busy: true, window: 'open', tier: 'ask', last_activity: iso(3), uncommitted: 5, windows: ['w5'] },
    { id: 't6', name: 'Update homepage copy', project: 'shop-web', branch: 'home-copy', main_branch: 'main', stage: 'merged', merged_at: iso(95), release_check: true, busy: false, window: 'open', tier: 'ask', last_activity: iso(95), windows: ['w6'] },
    { id: 't7', name: 'Fix typo on login page', project: 'shop-web', branch: 'login-typo', main_branch: 'main', stage: 'released', released_at: iso(32), release_check: true, busy: false, window: 'open', tier: 'ask', last_activity: iso(32), windows: ['w7'] },
    { id: 't8', name: 'Index the orders table', project: 'shop-api', branch: 'orders-index', main_branch: 'main', stage: 'doing', busy: false, window: 'open', tier: 'ask', last_activity: iso(6), windows: ['w8'] },
    { id: 't9', name: 'Remove old report scripts', project: 'shop-api', branch: 'cleanup-reports', main_branch: 'main', stage: 'doing', busy: false, window: 'stopped', tier: 'ask', last_activity: iso(70), uncommitted: 2, windows: ['w9'] },
    { id: 't10', name: 'Sync cart quantities', project: 'mobile-app', branch: 'cart-sync', main_branch: 'main', stage: 'doing', busy: false, window: 'closed', tier: 'ask', last_activity: iso(60 * 5), uncommitted: 4, windows: ['w10'] },
    { id: 't11', name: 'Homepage redesign', project: 'shop-web', branch: 'home-redesign', main_branch: 'main', stage: 'merged', merged_at: iso(60 * 20), release_check: true, busy: false, window: 'closed', tier: 'ask', last_activity: iso(60 * 20), windows: ['w11'] },
    { id: 't12', name: 'Write up design review notes', project: 'design-notes', stage: 'no_change', busy: false, window: 'open', tier: 'ask', last_activity: iso(60 * 3), windows: ['w12'] },
    { id: 't13', name: 'Coupon expiry reminders', project: 'shop-api', branch: 'coupon-reminder', main_branch: 'main', stage: 'doing', busy: true, window: 'collapsed', tier: 'official', last_activity: iso(9), uncommitted: 2, windows: ['w13'] },
    { id: 't14', name: 'Upgrade to React Native 0.82', project: 'mobile-app', branch: 'rn-082', main_branch: 'main', stage: 'merged', merged_at: iso(60 * 24 * 2), busy: false, window: 'closed', tier: 'ask', last_activity: iso(60 * 24 * 2), windows: ['w14'] },
    { id: 't16', name: 'Typo-tolerant product search', project: 'shop-api', branch: 'search-pinyin', main_branch: 'main', stage: 'merged', merged_at: iso(60 * 5), busy: false, window: 'closed', tier: 'ask', last_activity: iso(60 * 5), windows: ['w16'] },
    { id: 't17', name: 'Shipment tracking on order page', project: 'mobile-app', branch: 'order-tracking', main_branch: 'main', stage: 'merged', merged_at: iso(60 * 26), busy: false, window: 'closed', tier: 'ask', last_activity: iso(60 * 26), windows: ['w17'] },
    { id: 't18', name: 'Fix refund rounding', project: 'shop-api', branch: 'refund-rounding', main_branch: 'main', stage: 'merged', merged_at: iso(60 * 24 * 3), busy: false, window: 'closed', tier: 'ask', last_activity: iso(60 * 24 * 3), windows: ['w18'] },
    { id: 't19', name: 'New contact details in footer', project: 'shop-web', branch: 'footer-contact', main_branch: 'main', stage: 'verified', released_at: iso(60 * 24 * 2), verified_at: iso(60 * 24 * 2 - 30), release_check: true, busy: false, window: 'closed', tier: 'ask', last_activity: iso(60 * 24 * 2), windows: ['w19'] },
    { id: 't20', name: 'Look into crashes in Sentry', project: 'mobile-app', stage: 'no_change', busy: false, window: 'closed', tier: 'ask', last_activity: iso(60 * 28), windows: ['w20'] },
    { id: 't15', name: 'Move inventory sync to a queue', project: 'shop-api', branch: 'inventory-queue', main_branch: 'main', stage: 'merged', merged_at: iso(60 * 24 * 8), busy: false, window: 'closed', tier: 'ask', last_activity: iso(60 * 24 * 8), windows: ['w15'] },
  ];
}

// ---------------- Card presets ----------------
const planTextEn = [
  'Goal: the order list is queried by user and order time, and it scans the whole table today (2.3 s in production).',
  '',
  '1. New migration 20261107_orders_user_created_idx: a composite index on orders(user_id, created_at DESC), built CONCURRENTLY so the table isn’t locked.',
  '2. Update OrderRepository.listByUser to sort in the new index’s order and drop the extra ORDER BY id.',
  '3. Add a test: with 100,000 orders, listByUser uses the index (Index Scan in EXPLAIN).',
  '4. Run the migration and the rollback locally to make sure it can be undone.',
  '',
  'Out of scope: no schema changes, no production data touched. Before release, you confirm when the migration runs.',
].join('\n');
const planText = translateLines(planTextEn, LANG);

function preset(id: string, minAgo: number): Card {
  const since = iso(minAgo);
  switch (id) {
    case 'cmd':
      // Run-command cards carry plain language: explain is what the Rust core's explain.rs computes for this command
      return {
        id: 'c_cmd', kind: 'permission', task_id: 't1', title: 'Pull the latest main from the server and merge it into this branch', tool: 'bash',
        command: 'cd "~/code/shop-api/.claude/worktrees/export-csv-861a48"; git status --short | grep -v \'^??\' | head; git fetch -q upstream && git merge --no-edit upstream/main 2>&1 | tail -3; git diff --name-only --diff-filter=U',
        since, choices: ['allow', 'allow_always', 'deny', 'explain'],
        explain: { impact: 'local', more: 0, steps: [{ k: 'cd', x: 'export-csv-861a48' }, { k: 'git.status' }, { k: 'git.fetch' }, { k: 'git.merge', x: 'upstream/main' }, { k: 'git.conflicts' }] },
      } as Card;
    case 'edit':
      return {
        id: 'c_edit', kind: 'permission', task_id: 't2', tool: 'edit', file: 'src/payments/webhook.ts', since, choices: ['allow', 'deny', 'allow_edits'], add: 4, del: 1,
        diff: [
          { op: ' ', text: 'export async function handlePaid(evt: PaidEvent) {' },
          { op: '-', text: '  await orders.markPaid(evt.orderId);' },
          { op: '+', text: '  const seen = await idempotency.seen(evt.id);' },
          { op: '+', text: '  if (seen) return { ok: true, duplicate: true };' },
          { op: '+', text: '  await orders.markPaid(evt.orderId);' },
          { op: '+', text: '  await idempotency.remember(evt.id, { ttlDays: 7 });' },
          { op: ' ', text: '}' },
        ],
      };
    case 'q2':
      return { id: 'c_q2', kind: 'question', task_id: 't5', question: 'Ask for push permission on first launch, or after the first order?', options: [{ id: 'o1', label: 'After the first order' }, { id: 'o2', label: 'On first launch' }], since };
    case 'plan':
      return { id: 'c_plan', kind: 'plan', task_id: 't8', title: 'Migration plan: index the orders table', text: planText, since, choices: ['approve', 'reject'] } as Card;
    case 'merge':
      return { id: 'c_merge', kind: 'merge', task_id: 't3', title: 'Ready to merge', branch: 'lazy-images', main_branch: 'main', commits: 3, files: 6, committed_at: iso(38), say: 'Merge lazy-images into main', since, choices: ['merge'] };
    case 'release':
      return { id: 'c_release', kind: 'release', task_id: 't6', project: 'shop-web', last_release_at: iso(60 * 24 * 3), live_version: 'v2.7.1', items: [{ task_id: 't6', name: 'Update homepage copy', merged_at: iso(95) }, { task_id: 't11', name: 'Homepage redesign', merged_at: iso(60 * 20) }], say: 'Release shop-web (with 2 changes)', since, choices: ['release'] };
    case 'web':
      return { id: 'c_web', kind: 'permission', task_id: 't5', tool: 'web_fetch', url: 'https://firebase.google.com/docs/cloud-messaging/ios/get-started', since, choices: ['allow', 'deny'] };
    case 'tool':
      return { id: 'c_tool', kind: 'permission', task_id: 't3', tool: 'mcp__github__create_pull_request', params: '{"repo":"acme/shop-web","base":"main","head":"lazy-images","title":"Lazy-load product page images"}', since, choices: ['allow', 'deny'] };
    case 'q4':
      return {
        id: 'c_q4', kind: 'question', task_id: 't1', question: 'Which format should amounts use in the exported CSV?', since,
        options: [
          { id: 'a', label: 'Two decimals', description: '12.50, ready to use in finance spreadsheets' },
          { id: 'b', label: 'Integer in cents', description: '1250, same as in the database, no precision issues' },
          { id: 'c', label: 'With currency symbol', description: '$12.50, easy for people to read, but Excel does not treat it as a number' },
        ],
      };
    case 'multi':
      return { id: 'c_multi', kind: 'question', task_id: 't5', question: 'Which kinds of push notifications should v1 support?', multi: true, since, options: [{ id: 'm1', label: 'Shipping updates' }, { id: 'm2', label: 'Price drops' }, { id: 'm3', label: 'Coupons about to expire' }, { id: 'm4', label: 'Marketing campaigns' }] };
    case 'free':
      return { id: 'c_free', kind: 'question', task_id: 't12', question: 'Should the “TBD” items in the review notes be collected into a separate page? If so, write a title.', free_text: true, since, options: [] };
    case 'bigedit': {
      const lines = [
        { op: ' ' as const, text: "import { stringify } from 'csv-stringify/sync';" },
        { op: '+' as const, text: '' },
        { op: '+' as const, text: 'export function ordersToCsv(rows: OrderRow[]) {' },
        { op: '+' as const, text: '  return stringify(rows.map(toCsvRow), {' },
        { op: '+' as const, text: "    header: true, columns: ['Order no.', 'Ordered at', 'Amount', 'Status'], bom: true," },
        { op: '+' as const, text: '  });' },
        { op: '+' as const, text: '}' },
        { op: '+' as const, text: '' },
        { op: '+' as const, text: 'function toCsvRow(r: OrderRow) {' },
        { op: '+' as const, text: '  return [r.id, formatTime(r.createdAt), formatMoney(r.amountCents), statusText(r.status)];' },
        { op: '+' as const, text: '}' },
        { op: '-' as const, text: 'export const ordersToCsv = notImplemented;' },
        { op: '+' as const, text: '' },
        { op: '+' as const, text: 'export const CSV_MAX_ROWS = 50_000;' },
      ];
      return { id: 'c_bigedit', kind: 'permission', task_id: 't1', tool: 'write', file: 'src/export/csv.ts', diff: lines, add: 38, del: 1, since, choices: ['allow', 'deny', 'allow_edits'] };
    }
    case 'cmd2':
      return { id: 'c_cmd2', kind: 'permission', task_id: 't13', title: 'Push the finished branch to the server so a teammate can review it', tool: 'bash', command: 'git push -u origin coupon-reminder', since, choices: ['allow', 'allow_always', 'deny', 'explain'], explain: { impact: 'remote', more: 0, steps: [{ k: 'git.push' }] } } as Card;
    case 'q2b':
      return { id: 'c_q2b', kind: 'question', task_id: 't4', question: 'The checkout test sometimes times out on Safari. Raise the timeout from 5 to 15 seconds for now?', options: [{ id: 'y', label: 'Raise to 15 seconds' }, { id: 'n', label: 'Find the cause first' }], since };
  }
  throw new Error('no such preset: ' + id);
}

// Scenes: each scene is a set of cards (sorted by how long they have waited, the longest first)
const SCENES: Record<string, [string, number][]> = {
  main: [['cmd', 14], ['edit', 9], ['q2', 7], ['plan', 5], ['merge', 3], ['release', 1]],
  all: [['cmd', 21], ['edit', 17], ['q2', 15], ['plan', 12], ['merge', 10], ['release', 9], ['web', 8], ['q4', 6], ['multi', 5], ['tool', 4], ['bigedit', 3], ['free', 2]],
  kinds2: [['web', 8], ['tool', 6], ['q4', 5], ['multi', 4], ['bigedit', 3], ['free', 2]],
  few: [['cmd', 14], ['q2', 7]],
  one: [['cmd', 14]],
  empty: [],
};

function setScene(name: string) {
  const list = SCENES[name];
  if (!list) throw new Error('no such scene: ' + name);
  fake.cards = list.map(([p, m]) => preset(p, m));
  fake.tasks = baseTasks();
  if (name === 'empty') fake.tasks = fake.tasks.map((t) => (t.id === 't4' ? { ...t, last_activity: iso(2) } : t));
  fake.version += 1;
  fake.snapshot();
}

// ---------------- Task detail ----------------
function details() {
  const m = (who: 'you' | 'claude', text: string, minAgo: number, via?: 'phone' | 'pc') => ({ who, text, at: iso(minAgo), ...(via ? { via } : {}) });
  const d = new Map<string, TaskDetail>();
  d.set('t1', {
    task_id: 't1',
    started_at: iso(95),
    running: [{ command: 'pnpm --filter shop-api test -- export.int.test.ts', since: new Date(Date.now() - 38_000).toISOString() }],
    changes: { committed: false, files: [{ path: 'src/export/csv.ts', add: 38, del: 1, new: true }, { path: 'src/routes/orders.ts', add: 12, del: 3 }, { path: 'test/export.int.test.ts', add: 46, del: 0, new: true }, { path: '.env.local', add: 1, del: 0 }] },
    commands: [{ command: 'pnpm add csv-stringify', at: iso(31) }, { command: 'git diff --stat', at: iso(18) }, { command: 'pnpm --filter shop-api lint', at: iso(9) }],
    messages: [
      m('you', 'Add “Export CSV” to the order list. Export whatever the current filters show, up to 50,000 rows.', 92, 'pc'),
      m('claude', 'OK. I’ll write ordersToCsv in src/export first, then add the /orders/export endpoint and an integration test. I’ll add a BOM so Excel opens it cleanly.', 91),
      m('you', 'Use two decimals for amounts for now. Over 50,000 rows, tell them to export in batches.', 40, 'phone'),
      m('claude', 'Got it. Over 50,000 rows the endpoint returns 413 with a message. On the front end I’ll only change the message, not the styling. Running the integration tests now.', 39),
    ],
    earlier: 6,
  });
  d.set('t2', {
    task_id: 't2', started_at: iso(140),
    changes: { committed: false, files: [{ path: 'src/payments/webhook.ts', add: 4, del: 1 }] },
    commands: [{ command: 'rg "markPaid" src', at: iso(12) }],
    messages: [m('you', 'Payment webhooks sometimes arrive twice and the same order gets paid twice. Make it idempotent and dedupe by event id.', 130, 'pc'), m('claude', 'I looked at webhook.ts first: the event id is in evt.id. I plan to keep it in Redis for 7 days and answer duplicates with 200 right away.', 128)],
    earlier: 2,
  });
  d.set('t3', {
    task_id: 't3', started_at: iso(240), turn_done_at: iso(4),
    changes: { committed: true, files: [{ path: 'src/components/ProductGallery.tsx', add: 41, del: 18 }, { path: 'src/hooks/useInView.ts', add: 27, del: 0, new: true }, { path: 'src/pages/product/[id].tsx', add: 6, del: 2 }, { path: 'test/gallery.test.tsx', add: 33, del: 0, new: true }, { path: 'package.json', add: 1, del: 0 }, { path: 'pnpm-lock.yaml', add: 12, del: 0 }] },
    commands: [{ command: 'pnpm test gallery', at: iso(44) }, { command: 'pnpm build', at: iso(41) }, { command: 'git commit -m "Lazy-load product page images"', at: iso(38) }],
    messages: [m('you', 'Lazy-load the product page images below the fold.', 230, 'pc'), m('claude', 'Done: the first 3 images load as before, the rest load 200px before they scroll into view. Lighthouse performance went from 71 to 89. 3 commits are in. Tell me whether to merge.', 4)],
    earlier: 3,
  });
  d.set('t4', { task_id: 't4', started_at: iso(180), running: [{ command: 'pnpm playwright test checkout.spec.ts', since: iso(47) }], commands: [{ command: 'pnpm playwright install webkit', at: iso(55) }], messages: [m('you', 'Add end-to-end tests for checkout, on all three browsers.', 175, 'pc'), m('claude', 'Running checkout.spec.ts on all three browsers.', 48)], earlier: 0 });
  d.set('t5', {
    task_id: 't5', started_at: iso(70),
    changes: { committed: false, files: [{ path: 'ios/MobileApp/AppDelegate.swift', add: 22, del: 0 }, { path: 'src/push/register.ts', add: 58, del: 0, new: true }, { path: 'src/screens/Settings.tsx', add: 14, del: 2 }, { path: 'android/app/build.gradle', add: 3, del: 0 }, { path: 'ios/GoogleService-Info.plist', add: 1, del: 0 }] },
    commands: [{ command: 'pnpm add @react-native-firebase/messaging', at: iso(50) }, { command: 'cd ios && pod install', at: iso(46) }],
    messages: [m('you', 'Hook up Firebase push for both platforms, and add a switch in Settings.', 68, 'pc'), m('claude', 'Registration is wired up on both platforms, and Settings has the switch. One thing for you to decide: when to ask for push permission.', 7)],
    earlier: 0,
  });
  d.set('t8', { task_id: 't8', started_at: iso(30), commands: [{ command: 'psql -c "EXPLAIN ANALYZE SELECT ... FROM orders WHERE user_id = $1"', at: iso(14) }], messages: [m('you', 'The order list is too slow. Work out how to index it, and show me a plan first.', 28, 'phone'), m('claude', 'I checked the query plan: it’s a full table scan. The plan is ready for your approval.', 5)], earlier: 0 });
  d.set('t9', { task_id: 't9', started_at: iso(200), stopped_at: iso(70), changes: { committed: false, files: [{ path: 'scripts/reports/daily.js', add: 0, del: 120 }, { path: 'scripts/reports/README.md', add: 4, del: 9 }] }, messages: [m('you', 'Nobody uses the old reports scripts anymore. Delete them and note it in the README.', 190, 'pc'), m('claude', 'Deleted daily.js and updated the README. weekly.js is still used by cron, so I stopped to ask you.', 72)], earlier: 1 });
  d.set('t10', { task_id: 't10', started_at: iso(60 * 7), changes: { committed: false, files: [{ path: 'src/cart/sync.ts', add: 64, del: 20 }, { path: 'src/cart/store.ts', add: 12, del: 5 }, { path: 'src/cart/sync.test.ts', add: 40, del: 0, new: true }, { path: 'src/api/cart.ts', add: 6, del: 1 }] }, messages: [m('you', 'Cart quantities don’t match between the app and the web. Sync them, with the server as the source of truth.', 60 * 7, 'pc'), m('claude', 'Sync is done: on a conflict, the server’s quantity wins and the user gets a notice. Tests pass. Not committed yet.', 60 * 5)], earlier: 4 });
  d.set('t13', { task_id: 't13', started_at: iso(40), running: [{ command: 'pnpm prisma migrate dev --name coupon_reminded_at', since: iso(1) }], messages: [m('you', 'Send a reminder 3 days before a coupon expires. Run it every morning at 9.', 38, 'pc')], earlier: 0 });
  d.set('t12', { task_id: 't12', started_at: iso(200), turn_done_at: iso(60 * 3), messages: [m('you', 'Turn this week’s three design reviews into one page, grouped by screen.', 200, 'pc'), m('claude', 'Done, in reviews/2026-11-week1.md: three sections (home, product, checkout), each with decisions and open questions.', 60 * 3)], earlier: 0 });
  for (const t of baseTasks()) if (!d.has(t.id)) d.set(t.id, { task_id: t.id, started_at: t.last_activity, messages: [], earlier: 0 });
  return d;
}
fake.details = details();

// Changes page
fake.diffs.set('t1', {
  task_id: 't1',
  files: [
    { path: 'src/export/csv.ts', new: true, add: 38, del: 1, hunks: [{ lines: preset('bigedit', 0).diff as any }] },
    {
      path: 'src/routes/orders.ts', add: 12, del: 3,
      hunks: [
        { lines: [{ op: ' ', text: "router.get('/orders', listOrders);" }, { op: '+', text: "router.get('/orders/export', exportOrders);" }] },
        { lines: [{ op: '-', text: 'const MAX_PAGE = 100;' }, { op: '+', text: 'const MAX_PAGE = 100;' }, { op: '+', text: 'const MAX_EXPORT = CSV_MAX_ROWS;' }] },
        { lines: [{ op: ' ', text: 'async function exportOrders(req, res) {' }, { op: '+', text: '  const rows = await orders.search(req.query, { limit: MAX_EXPORT + 1 });' }, { op: '+', text: "  if (rows.length > MAX_EXPORT) return res.status(413).json({ error: 'too_many_rows' });" }, { op: '+', text: "  res.type('text/csv').send(ordersToCsv(rows));" }, { op: ' ', text: '}' }] },
      ],
    },
    { path: 'test/export.int.test.ts', new: true, add: 46, del: 0, hunks: [{ lines: Array.from({ length: 16 }, (_, i) => ({ op: '+' as const, text: i === 0 ? "describe('GET /orders/export', () => {" : i === 1 ? "  it('exports CSV by the current filter', async () => {" : `    expect(lines[${i - 1}]).toContain('${translateDemo(['Order no.', '2026-11-0', '12.50', 'Paid'][i % 4], LANG)}');` })) }] },
    { path: '.env.local', add: 1, del: 0, hidden: true },
  ],
});

// ---------------- Auto-decisions and activity log ----------------
fake.auto = {
  enabled: true,
  today: { allowed: 23, denied: 2 },
  items: [
    { id: 'a1', at: iso(3), verdict: 'allow', task_id: 't3', task_name: 'Lazy-load product page images', project: 'shop-web', rule_id: 'r_test', rule_label: 'Run the tests the project declares', command: 'pnpm test gallery' },
    { id: 'a2', at: iso(8), verdict: 'allow', task_id: 't3', task_name: 'Lazy-load product page images', project: 'shop-web', rule_id: 'r_build', rule_label: 'Local build', command: 'pnpm build' },
    { id: 'a3', at: iso(16), verdict: 'deny', task_id: 't3', task_name: 'Lazy-load product page images', project: 'shop-web', rule_id: 'r_push', rule_label: 'git push', command: 'git push origin main' },
    { id: 'a4', at: iso(22), verdict: 'allow', task_id: 't3', task_name: 'Lazy-load product page images', project: 'shop-web', rule_id: 'r_git', rule_label: 'Check git status and diff', command: 'git diff --stat' },
    { id: 'a5', at: iso(41), verdict: 'deny', task_id: 't3', task_name: 'Lazy-load product page images', project: 'shop-web', rule_id: 'r_rm', rule_label: 'rm', command: 'rm -rf dist' },
    { id: 'a6', at: iso(44), verdict: 'allow', task_id: 't3', task_name: 'Lazy-load product page images', project: 'shop-web', rule_id: 'r_lint', rule_label: 'Lint and format', command: 'pnpm lint --fix' },
  ],
};
fake.log = [
  { at: iso(5), kind: 'say', device: PHONE_NAME, task_id: 't1', task_name: 'Export orders as CSV', text: 'Use two decimals for amounts for now. Over 50,000 rows, tell them to export in batches.', delivered: true },
  { at: iso(11), kind: 'answer', device: PHONE_NAME, task_id: 't2', task_name: 'Dedupe payment webhooks', text: 'allow' },
  { at: iso(26), kind: 'new', device: PHONE_NAME, task_id: 't8', task_name: 'Index the orders table', text: 'The order list is too slow. Work out how to index it, and show me a plan first.' },
  { at: iso(58), kind: 'tier', device: PHONE_NAME, task_id: 't3', task_name: 'Lazy-load product page images', text: 'auto' },
  { at: iso(60 * 3), kind: 'answer', device: LABEL, task_id: 't5', task_name: 'Add push notifications', text: 'deny' },
  { at: iso(60 * 20), kind: 'merge', device: PHONE_NAME, task_id: 't11', task_name: 'Homepage redesign' },
  { at: iso(60 * 22), kind: 'release', device: PHONE_NAME, task_id: 't14', task_name: 'Upgrade to React Native 0.82' },
];

// ---------------- Today ----------------
function daily(status: 'ok' | 'none' | 'skipped' | 'expired' | 'new' | 'desktop'): DailyBatch {
  const today = dayStr(0);
  const b: DailyBatch = {
    batch_id: `b_${Date.now().toString(36)}`,
    revision: Date.now(),
    day: today,
    status: status === 'none' ? 'none' : status === 'skipped' ? 'skipped' : 'ok',
    valid_until: status === 'expired' ? iso(5) : isoIn(12 * 60),
    source: { generated_at: iso(3 * 60 + 10), windows_read: 11, windows_empty: 2, verified: 'partial' },
    suggestions: status === 'none' || status === 'skipped' ? [] : [
      { item_id: `s_${today}_01`, stable_key: 'shop-web-lazy-merge', rank: 1, title: 'Merge image lazy-loading into main', detail: '3 commits passed tests and build, and Lighthouse went from 71 to 89. Leaving it longer risks conflicts with the checkout changes.', basis: [{ text: 'Branch lazy-images has 3 commits, committed 38 minutes ago', verified: true }, { text: 'pnpm test gallery and pnpm build both passed', verified: true }], action_kind: 'can_run', project_key: 'p2', task_ref: { branch: 'lazy-images' }, requires_human: false, cost_note: 'Merges locally only, no release' },
      { item_id: `s_${today}_02`, stable_key: 'shop-web-release', rank: 2, title: 'Release shop-web with the homepage redesign and copy', detail: 'The redesign went into main yesterday and the copy today. Production is still on v2.7.1 from 3 days ago.', basis: [{ text: 'main is 2 changes ahead of production', verified: true }, { text: 'On Tuesday you said “ship it once the redesign is in”', verified: true }], action_kind: 'look_only', project_key: 'p2', task_ref: { branch: 'home-copy' }, requires_human: false },
      { item_id: `s_${today}_03`, stable_key: 'checkout-e2e-stuck', rank: 3, title: 'See why the checkout tests are stuck', detail: 'Playwright has printed nothing for 47 minutes. It may be stuck on Safari.', basis: [{ text: 'The last command was pnpm playwright test checkout.spec.ts', verified: true }, { text: 'Possibly stuck on a Safari sign-in prompt', verified: false }], action_kind: 'look_only', project_key: 'p2', task_ref: { branch: 'checkout-e2e' }, requires_human: false },
      { item_id: `s_${today}_04`, stable_key: 'cart-sync-commit', rank: 4, title: 'Commit the cart sync', detail: '4 files changed and tests pass, but the window closed 5 hours ago and nothing is committed.', basis: [{ text: 'cart-sync has 4 uncommitted files', verified: true }], action_kind: 'can_run', project_key: 'p3', requires_human: false },
      { item_id: `s_${today}_05`, stable_key: 'infra-cert', rank: 5, title: 'Renew the certificate for the api domain', detail: 'The certificate expires on November 19, in 12 days.', basis: [{ text: 'infra’s cert-check says it expires in 12 days', verified: true }], action_kind: 'can_run', project_key: 'p5', requires_human: true, cost_note: 'Needs you to sign in to the cloud console' },
      { item_id: `s_${today}_06`, stable_key: 'design-review-followup', rank: 6, title: 'Send the 4 open design questions to the designer', basis: [{ text: 'The review notes have 4 open items', verified: true }], action_kind: 'can_run', project_key: 'p4', requires_human: false },
      { item_id: `s_${today}_07`, stable_key: 'meet-pm', rank: 7, title: 'Go over the push copy with the PM in person', basis: [{ text: 'You said the push copy should be decided in person', verified: true }], action_kind: 'cannot_help', requires_human: true },
    ],
    revisit: status === 'none' || status === 'skipped' ? [] : [
      { item_id: `r_${today}_01`, stable_key: 'webhook-dup-3days', due_day: today, title: 'Check whether payment webhooks still double-charge', note: 'You said to check the logs three days after release', source_quote: 'Ship it, then in three days check the logs for duplicate evt.id', project_key: 'p1' },
    ],
    skipped_notes: ['infra’s Terraform upgrade: waits for next week’s maintenance window, too early to raise now'],
    notice: status === 'skipped' ? 'no_run' : null,
  };
  if (status === 'new') b.installed_days = 2;
  if (status === 'desktop') b.desktop_app = false;
  return b;
}
const recap = { day: dayStr(-1), stats: { projects: 4, windows: 11, commits: 27, releases: 1 }, items: [
  { name: 'Homepage redesign merged into main', project: 'shop-web', done: true, task_ref: { task_id: 't11' } },
  { name: 'React Native 0.82 upgrade released', project: 'mobile-app', done: true, task_ref: { task_id: 't14' } },
  { name: 'Sync cart quantities', project: 'mobile-app', done: false, files: 4, task_ref: { task_id: 't10' } },
  { name: 'Dedupe payment webhooks', project: 'shop-api', done: false, files: 1, task_ref: { task_id: 't2' } },
  { name: 'Write up design review notes', project: 'design-notes', done: true, task_ref: { task_id: 't12' } },
] };
// Do not send the Today batch at first (take the "daily suggestions not enabled" screenshot first); send it once enabled
fake.daily = null;
fake.recap = recap as any;

// ---------------- Receiving files ----------------
const inbox = path.resolve(here, '../.phone-inbox.local');
if (cfg.pc.sign_priv) {
  const pcId: Identity = { id: cfg.pc.id, signPriv: cfg.pc.sign_priv, signPub: cfg.pc.sign_pub, agreePriv: cfg.pc.agree_priv, agreePub: cfg.pc.agree_pub };
  const signed = async (method: string, p: string) => {
    const c = await (await fetch(`${API}/v1/devices/${pcId.id}/challenge`, { method: 'POST', headers: { 'x-forwarded-proto': 'https' } })).json();
    return fetch(API + p, { method, headers: { 'x-forwarded-proto': 'https', 'x-device-id': pcId.id, 'x-nonce': c.nonce, 'x-signature': sign(pcId, actionMessage(pcId.id, c.nonce, method, p)) } });
  };
  fake.fetchBlob = async (blob, i) => {
    const r = await signed('GET', `/v1/blobs/${blob}/${i}`);
    if (!r.ok) return null;
    return b64decode((await r.json()).data);
  };
  fake.saveFile = (name, data) => {
    mkdirSync(inbox, { recursive: true });
    const safe = name.replace(/[\/]/g, '_');
    writeFileSync(path.join(inbox, safe), data);
    console.log(`demo computer: received file ${safe} (${data.length} bytes)`);
    return `.pocketpane/inbox/${safe}`;
  };
}

setScene('main');

// ---------------- Control port ----------------
const commands: Record<string, (a: string[]) => unknown> = {
  scene: ([n]) => setScene(n),
  // A new card arrives (added at the bottom)
  add: ([p, m]) => fake.addCard(preset(p, Number(m ?? 0))),
  // Answered on the computer first
  pcanswer: ([id]) => fake.answerOnPc(id),
  remove: ([id]) => fake.removeCard(id, 'answered_on_phone'),
  offline: () => ((online = false), (fake.deaf = true)),
  online: () => ((online = true), (fake.deaf = false), fake.heartbeat(), fake.snapshot(), fake.sendDaily()),
  quota: ([k]) => {
    fake.computer = { ...fake.computer, quota: quota(k) as any, today_tokens: k === 'none' ? 0 : 1_240_000 };
    fake.version += 1;
    fake.snapshot();
  },
  daily: ([k]) => {
    fake.daily = daily(k as any);
    fake.sendDaily();
  },
  // Task detail changes state: t1 finishes this turn / resumes running
  turndone: ([id]) => {
    const d = fake.details.get(id)!;
    fake.details.set(id, { ...d, running: [], turn_done_at: new Date().toISOString(), messages: [...(d.messages ?? []), { who: 'claude', text: 'All 12 integration tests pass. Exporting 50,000 rows takes 1.8 s, with a 140 MB memory peak. Want me to commit?', at: new Date().toISOString() }] });
    const t = fake.tasks.find((x) => x.id === id)!;
    fake.upsertTask({ ...t, busy: false, last_activity: new Date().toISOString() });
    fake.sendDetail(id);
  },
  reset: () => {
    fake.details = details();
    setScene('main');
  },
  snapshot: () => fake.snapshot(),
  // Online but not answering (heartbeats still sent, everything received is dropped): creates "not delivered to the computer, tap again"; hear restores
  deaf: () => (fake.deaf = true),
  hear: () => (fake.deaf = false),
  stopfail: () => (fake.stopFails = true),
  stopok: () => (fake.stopFails = false),
  // Make a task stop at a dialog in its own window waiting for you (the Pane "waiting in the window" card): inwin t2 [background|terminal]
  inwin: ([id, place]) => {
    const t = fake.tasks.find((x) => x.id === (id ?? 't2'))!;
    const bg = (place ?? 'background') === 'background';
    fake.upsertTask({ ...t, waiting_in_window: true, in_window: { waits_for: 'permission', place: bg ? 'background' : 'app', app: bg ? null : 'Terminal', short_id: bg ? 'a3f9' : null, since: iso(4), asked: 'Run pnpm test', command: 'pnpm test', why: 'returned', can_open: true, can_stop: bg } });
  },
  state: () => ({ online, cards: fake.cards.map((c) => c.id), executed: fake.executed.length, dailyLog: fake.dailyLog }),
};
createServer((req, res) => {
  const parts = (req.url ?? '/').split('?')[0].split('/').filter(Boolean).map(decodeURIComponent);
  const fn = commands[parts[0] ?? ''];
  if (!fn) {
    res.writeHead(404).end('Commands: ' + Object.keys(commands).join(' ') + '\n');
    return;
  }
  try {
    const out = fn(parts.slice(1));
    console.log('demo computer: control', parts.join(' '));
    res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' }).end(JSON.stringify(out ?? 'ok') + '\n');
  } catch (e: any) {
    res.writeHead(400).end(String(e?.message ?? e) + '\n');
  }
}).listen(CTL, '127.0.0.1', () => console.log(`demo computer: control port http://127.0.0.1:${CTL}/`));

const hb = setInterval(() => {
  if (online) fake.heartbeat();
}, 10_000);
let lastCount = 0;
setInterval(() => {
  if (fake.executed.length !== lastCount) {
    for (const m of fake.executed.slice(lastCount)) console.log('demo computer: received', m.type, m.card_id ?? m.task_id ?? m.project_id ?? '', m.choice ?? m.text ?? '');
    lastCount = fake.executed.length;
  }
}, 300);
setTimeout(() => {
  clearInterval(hb);
  client.close();
  console.log('demo computer: time is up, exiting');
  process.exit(0);
}, seconds * 1000);
