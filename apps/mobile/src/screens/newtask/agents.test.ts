import { test } from 'node:test';
import assert from 'node:assert/strict';
import { agentChoices, agentChromeOpts, agentLabel, agentMenu, agentPicked, chromeOn, offeredAgents, otherAgents, pickedAgent } from './agents.ts';

const tr = (k: string) => `<${k}>`;
const pc = { agents: [{ name: 'claude' }, { name: 'Explore' }, { name: 'Plan' }, { name: 'brand-new' }] };

test('only computers that list helpers get the picker', () => {
  assert.equal(offeredAgents({}), null);
  assert.equal(offeredAgents({ agents: [] }), null);
  assert.deepEqual(offeredAgents(pc), ['claude', 'Explore', 'Plan', 'brand-new']);
});

test('none first, built-in ones with our sentence, others by name only', () => {
  const m = agentMenu({ agent: null, offered: offeredAgents(pc)! }, tr);
  assert.deepEqual(m.map((x) => x.id), ['agent:none', 'agent:claude', 'agent:Explore', 'agent:Plan', 'agent:brand-new']);
  assert.equal(m[0].on, true);
  assert.equal(m[0].title, '<agent.none>');
  assert.equal(m[3].title, 'Plan');
  assert.equal(m[3].sub, '<agent.desc.Plan>');
  assert.equal(m[4].sub, undefined);
  const p = agentMenu({ agent: 'Plan', offered: ['Plan'] }, tr);
  assert.equal(p[0].on, false);
  assert.equal(p[1].on, true);
});

test('picking and what the button says', () => {
  assert.equal(agentPicked('agent:none'), null);
  assert.equal(agentPicked('agent:Plan'), 'Plan');
  assert.equal(agentPicked('auto'), undefined);
  assert.equal(agentLabel(null, tr), '<agent.noneShort>');
  assert.equal(agentLabel('Explore', tr), 'Explore');
  // Another computer's project without that helper: back to none.
  assert.equal(pickedAgent('Plan', ['Explore']), null);
  assert.equal(pickedAgent('Plan', null), null);
  assert.equal(pickedAgent('Plan', ['Plan']), 'Plan');
});

test('chrome starts off whatever last time was, an older computer has no switch', () => {
  assert.equal(chromeOn(null, {}), null);
  assert.equal(chromeOn(true, {}), null);
  assert.equal(chromeOn(null, { new_task_chrome: true }), false);
  assert.equal(chromeOn(null, { new_task_chrome: false }), false);
  assert.equal(chromeOn(true, { new_task_chrome: false }), true);
  assert.equal(chromeOn(false, { new_task_chrome: true }), false);
});

test('what goes with task.new', () => {
  assert.deepEqual(agentChromeOpts(null, null), {});
  assert.deepEqual(agentChromeOpts('Plan', false), { agent: 'Plan', chrome: false });
  assert.deepEqual(agentChromeOpts(null, true), { chrome: true });
});

test('the helper card: all of them laid out, the others named while folded', () => {
  const c = agentChoices(['Plan', 'brand-new'], tr);
  assert.deepEqual(c.map((x) => x.name), [null, 'Plan', 'brand-new']);
  assert.equal(c[0].title, '<agent.none>');
  assert.equal(c[0].desc, '<agent.noneDesc>');
  assert.equal(c[1].desc, '<agent.desc.Plan>');
  assert.equal(c[2].desc, undefined);
  assert.deepEqual(otherAgents(null, ['Plan', 'brand-new'], tr), ['Plan', 'brand-new']);
  assert.deepEqual(otherAgents('Plan', ['Plan', 'brand-new'], tr), ['<agent.none>', 'brand-new']);
});
