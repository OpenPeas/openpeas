// Usage schema 2: the phone sends usage.request, the simulated computer replies with usage, and the phone core stores it by range and by task,
// together with the time received on the phone; the old format (schema 1) is also accepted without crashing; the simulated computer's sample numbers add up across all items.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { newKeyPair } from '../crypto/e2e.ts';
import { SyncCore } from './core.ts';
import { FakePc } from './fakePc.ts';
import { fakeUsage } from './fakeUsage.ts';
import { parseUsage, tokSum, type Usage } from './usage.ts';

const NOW = new Date(2026, 10, 12, 15, 0).getTime(); // 12 November (Thursday) afternoon, local time

function setup(now = NOW) {
  const phoneKeys = newKeyPair();
  const pcKeys = newKeyPair();
  const phoneId = 'd_' + 'a'.repeat(24);
  const pcId = 'd_' + 'b'.repeat(24);
  const toPc: string[] = [];
  const toPhone: string[] = [];
  let clock = now;
  const phone = new SyncCore({ me: { id: phoneId, agreePriv: phoneKeys.privateKey }, myAgreePub: phoneKeys.publicKey, pc: { id: pcId, agreePub: pcKeys.publicKey }, topicToPc: 'x', publish: (_t, p) => (toPc.push(p), true), now: () => clock });
  const pc = new FakePc({ me: { id: pcId, agreePriv: pcKeys.privateKey }, myAgreePub: pcKeys.publicKey, phone: { id: phoneId, agreePub: phoneKeys.publicKey }, topicToPhone: 'y', publish: (_t, p) => void toPhone.push(p), now: () => clock });
  const flush = async () => {
    for (let i = 0; i < 50 && (toPc.length || toPhone.length); i++) {
      toPc.splice(0).forEach((p) => pc.receive('', p));
      toPhone.splice(0).forEach((p) => phone.receive('', p));
      await new Promise((r) => setImmediate(r));
    }
  };
  return { phone, pc, flush, tick: (ms: number) => (clock += ms) };
}

const cents = (v: number | null) => Math.round((v ?? 0) * 100);
const sumC = (xs: (number | null)[]) => xs.reduce<number>((a, v) => a + cents(v), 0);

test('US1 last 7 days, last 30 days and one task are stored separately, with the time received', async () => {
  const s = setup();
  s.phone.request('usage.request', { schema: 2, range: 'week' });
  s.phone.request('usage.request', { schema: 2, range: 'month' });
  s.phone.request('usage.request', { schema: 2, range: 'week', task_id: 't1' });
  await s.flush();
  const w = s.phone.usage.get('week')!;
  const m = s.phone.usage.get('month')!;
  const t = s.phone.usage.get('task:t1')!;
  assert.equal(w.u.schema, 2);
  assert.equal(w.u.days.length, 7);
  assert.equal(m.u.days.length, 30);
  assert.equal(w.at, NOW);
  assert.equal(t.u.task_id, 't1');
  assert.equal(t.u.by_task[0].name, 'Relay reconnect retry');
  assert.equal(t.u.by_task[0].branch, 'relay-retry');
});

test('US2 the screen set: the last 7 days adds up across all items (four kinds + other = the big number; every task, model, project, day = the total)', () => {
  for (const range of ['week', 'month'] as const) {
    const u = parseUsage(fakeUsage('study', NOW, range))!;
    const total = cents(u.total.usd);
    const k = u.total.usd_by_kind!;
    assert.equal(sumC([k.in, k.out, k.cr, k.cw]), total, `${range} four kinds`);
    assert.equal(sumC(u.by_task.map((x) => x.usd)), total, `${range} every task`);
    assert.equal(sumC(u.by_model!.map((x) => x.usd)), total, `${range} every model`);
    assert.equal(sumC(u.by_project.map((x) => x.usd)), total, `${range} every project`);
    assert.equal(sumC(u.days.map((x) => x.usd)), total, `${range} every day`);
    assert.equal(sumC(u.days.map((x) => x.official_usd)), cents(u.official_usd), `${range} Claude Code's daily number`);
    const tok = u.total.tokens;
    assert.equal(u.by_task.reduce((a, x) => a + x.tokens, 0), tok, `${range} tokens of tasks`);
    assert.equal(u.by_model!.reduce((a, x) => a + x.tokens, 0), tok, `${range} tokens of models`);
    assert.equal(u.by_project.reduce((a, x) => a + x.tokens, 0), tok, `${range} tokens of projects`);
    assert.equal(u.days.reduce((a, x) => a + x.tokens, 0), tok, `${range} tokens of days`);
    assert.equal(u.days.reduce((a, x) => a + (x.requests ?? 0), 0), u.total.requests, `${range} number of requests`);
    for (const d of u.days) if (d.official_usd !== null) assert.ok(d.official_usd >= (d.usd ?? 0), 'the daily Claude Code number is not smaller than ours (only the computer side replies it)');
  }
  const w = parseUsage(fakeUsage('study', NOW, 'week'))!;
  // the big number on the screen and a few samples
  assert.equal(cents(w.official_usd), 4638);
  assert.equal(cents(w.total.usd), 4607);
  assert.equal(w.total.requests, 1840);
  assert.equal(w.by_task.length, 9);
  assert.deepEqual(w.by_task.slice(0, 3).map((x) => [x.name, cents(x.usd)]), [['Relay reconnect retry', 1439], ['Website home page copy', 935], ['QR pairing implementation plan', 780]]);
  assert.deepEqual(w.by_model!.map((x) => [x.label, cents(x.usd)]), [['Opus 5.5', 3764], ['Sonnet 5.5', 824], ['Haiku 5.5', 19]]);
  assert.deepEqual(w.by_project.map((x) => [x.project, cents(x.usd)]), [['couchship', 2610], ['site', 1320], ['research', 677]]);
  const m = parseUsage(fakeUsage('study', NOW, 'month'))!;
  assert.equal(cents(m.official_usd), 16340);
  assert.equal(m.by_task.length, 31);
  assert.equal(m.since_install, '2026-11-01');
  // one task (F4)
  const t = parseUsage(fakeUsage('study', NOW, 'week', 't1'))!;
  const tk = t.total.usd_by_kind!;
  assert.equal(sumC([tk.in, tk.out, tk.cr, tk.cw]), 1439);
  assert.equal(sumC(t.days.map((d) => d.usd)), 1439);
  assert.equal(sumC(t.by_model!.map((x) => x.usd)), 1439);
  assert.deepEqual(t.by_model!.map((x) => [x.label, x.main, x.subagents]), [['Opus 5.5', true, 0], ['Haiku 5.5', false, 3]]);
  assert.equal(t.total.subagents, 3);
  assert.equal(t.total.requests, 412);
  assert.equal(t.official_usd, null, 'a task has no Claude Code number');
  assert.equal(t.days[0].day, '2026-11-09');
});

test('US3 the company Mac (second one): last 7 days $15.70, 20.6M, today $2.10', () => {
  const u = parseUsage(fakeUsage('office', NOW, 'week'))!;
  assert.equal(cents(u.official_usd), 1570);
  assert.equal(u.total.tokens, 20_600_000);
  assert.equal(cents(u.days[6].official_usd), 210);
  assert.equal(sumC(u.by_task.map((x) => x.usd)), cents(u.total.usd));
});

test('US4 models not in the price list: money null, not counted in the total, tokens still counted', () => {
  const u = parseUsage(fakeUsage('unpriced', NOW, 'week'))!;
  const odd = u.by_model!.find((m) => m.model === 'claude-future-9')!;
  assert.equal(odd.priced, false);
  assert.equal(odd.usd, null);
  assert.equal(u.by_model!.at(-1)!.model, 'claude-future-9', 'last');
  assert.equal(cents(u.total.usd), 4607, 'total unchanged');
  assert.equal(u.total.tokens, 60_880_000 + 2_400_000, 'tokens counted');
  assert.equal(u.by_task.find((x) => x.task_id === 't90')!.usd, null);
  // the name is written from the id; the amount that was not priced is carried separately, not treated as 0
  assert.equal(odd.label, 'Future 9');
  assert.equal(odd.unpriced_tok, 2_400_000);
  assert.deepEqual(u.by_task.find((x) => x.task_id === 't90')!.models, ['Future 9']);
  assert.equal(u.by_task.find((x) => x.task_id === 't90')!.unpriced_tok, 2_400_000);
  assert.equal(u.by_project.find((x) => x.project === 'research')!.unpriced_tok, 2_400_000);
  assert.equal(u.total.unpriced_tok, 2_400_000);
  assert.equal(u.days.at(-1)!.unpriced_tok, 2_400_000);
  assert.equal(u.by_model![0].unpriced_tok, 0, 'priced models have none');
});

test('US4b the computer gave no name (old computer): the phone writes it from the id; when an old computer does not send unpriced_tok it is 0', () => {
  const u = parseUsage({ type: 'usage', schema: 2, range: 'week', days: [{ day: '2026-11-12', tok: { in: 5 }, usd: 0 }], by_model: [{ model: 'claude-fable-5-3', priced: false, tok: { in: 5 }, usd: null }], total: { tok: { in: 5 }, usd: 0 } })!;
  assert.equal(u.by_model![0].label, 'Fable 5.3');
  assert.equal(u.by_model![0].unpriced_tok, 0);
  assert.equal(u.total.unpriced_tok, 0);
});

test('US4c other quotas Claude reports (quota.more): carried as is; an unrecognisable entry is skipped; an old computer that does not send it means none', () => {
  const u = parseUsage(fakeUsage('unpriced', NOW, 'week'))!;
  assert.deepEqual(u.quota!.more!.map((m) => [m.kind, m.pct, typeof m.reset_at]), [['seven_day_fable', 12, 'string'], ['spend_limit', 64, 'undefined']]);
  assert.equal(parseUsage(fakeUsage('study', NOW, 'week'))!.quota!.more, undefined, 'not reported, not carried');
  const odd = parseUsage({
    type: 'usage', schema: 2, days: [],
    quota: { h5: null, d7: null, more: [{ kind: 'a', pct: 150 }, { kind: 'a', pct: 1 }, { kind: '', pct: 1 }, { pct: 1 }, null, 'x', { kind: 'b', pct: '5' }, { kind: 'c', pct: -3.4, reset_at: '' }, ...Array.from({ length: 20 }, (_, i) => ({ kind: `k${i}`, pct: 1 }))] },
  })!;
  assert.deepEqual(odd.quota!.more!.slice(0, 2), [{ kind: 'a', pct: 100 }, { kind: 'c', pct: 0 }], 'duplicate names: only the first counts, the percent is clamped to 0-100, an empty reset time is not carried');
  assert.equal(odd.quota!.more!.length, 8, 'at most 8 kinds');
  assert.equal(parseUsage({ type: 'usage', schema: 2, days: [], quota: { h5: null, d7: null, more: 'x' } })!.quota!.more, undefined);
});

test('US5 no usage yet (F7)', () => {
  const u = parseUsage(fakeUsage('empty', NOW, 'week'))!;
  assert.equal(u.has_data, false);
  assert.equal(u.days.length, 7);
  assert.equal(u.official_usd, null);
});

test('US6 old format (schema 1) does not crash: only tokens, money is always unavailable', async () => {
  const s = setup();
  s.pc.usageSchema1 = true;
  s.phone.request('usage.request', { schema: 2, range: 'week' });
  await s.flush();
  const u = s.phone.usage.get('week')!.u;
  assert.equal(u.schema, 1);
  assert.equal(u.total.usd, null);
  assert.equal(u.official_usd, null);
  assert.equal(u.total.usd_by_kind, null);
  assert.equal(u.total.tokens, 60_880_000);
  assert.equal(u.days[6].tokens, 11_500_000);
  assert.ok(u.by_task.every((x) => x.usd === null && x.tok === null));
  assert.equal(u.has_data, true);
});

test('US7 garbled messages or ones missing fields do not crash: not a usage message is treated as not received, missing ones as 0 / null', () => {
  assert.equal(parseUsage(null), null);
  assert.equal(parseUsage({ type: 'usage' }), null, 'no days');
  const u = parseUsage({ type: 'usage', schema: 2, range: 'week', days: [{}], by_model: null, total: { tok: { in: 1 } } }) as Usage;
  assert.equal(u.total.tokens, 1);
  assert.equal(u.by_model, null, 'model name unavailable: the whole block is not shown');
  assert.equal(u.days[0].usd, null);
  assert.equal(u.quota, null);
  const q = parseUsage({ type: 'usage', schema: 2, days: [], quota: { h5: { pct_left: 38, reset_at: 'x' }, d7: { pct: 80, reset_at: 'y' } } })!;
  assert.deepEqual(q.quota, { h5: { pct: 38, reset_at: 'x' }, d7: { pct: 80, reset_at: 'y' } }, 'both pct and pct_left from the draft are accepted');
});

test('US8 stored on the phone and read back: the next open first shows the last numbers (with the time they were fetched when the computer is offline)', async () => {
  const s = setup();
  s.phone.request('usage.request', { schema: 2, range: 'week' });
  await s.flush();
  const saved = JSON.parse(JSON.stringify(s.phone.exportState()));
  const s2 = setup();
  s2.phone.importState(saved);
  const w = s2.phone.usage.get('week')!;
  assert.equal(w.at, NOW);
  assert.equal(cents(w.u.official_usd), 4638);
  // an old cache without a usage entry can be read too
  s2.phone.importState({ ledger: null, lastSeen: 0, pending: [] });
  assert.equal(s2.phone.usage.size, 1);
});

test('US9 the later new numbers replace the old', async () => {
  const s = setup();
  s.phone.request('usage.request', { schema: 2, range: 'week' });
  await s.flush();
  s.tick(60_000);
  s.pc.usageKind = 'office';
  s.phone.request('usage.request', { schema: 2, range: 'week' });
  await s.flush();
  const w = s.phone.usage.get('week')!;
  assert.equal(w.at, NOW + 60_000);
  assert.equal(cents(w.u.official_usd), 1570);
  assert.equal(tokSum(w.u.total.tok!), 20_600_000);
});

test('the same usage is not asked for again within 1 minute; if it has not come by then, or has come, asking again is a new one', async () => {
  const { SyncCore } = await import('./core.ts');
  const { newKeyPair } = await import('../crypto/e2e.ts');
  const [me, pc] = [newKeyPair(), newKeyPair()];
  let now = 1_800_000_000_000;
  const core = new SyncCore({ me: { id: 'd_' + 'a'.repeat(24), agreePriv: me.privateKey }, myAgreePub: me.publicKey, pc: { id: 'd_' + 'b'.repeat(24), agreePub: pc.publicKey }, topicToPc: 'x', publish: () => true, now: () => now });
  const first = core.requestUsage('week');
  now += 20_000;
  assert.equal(core.requestUsage('week'), first);
  assert.notEqual(core.requestUsage('month'), first);
  assert.notEqual(core.requestUsage('week', 't_1'), first);
  now += 45_000;
  const again = core.requestUsage('week');
  assert.notEqual(again, first);
  now += 1_000;
  core.usage.set('week', { u: {} as any, at: now });
  now += 1_000;
  assert.notEqual(core.requestUsage('week'), again);
});
