// Modes follow the official five; the sixth, Don't ask, was added on 12-08
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MODES, modeMenu, modeOf, offeredModes, startMode, tierFor } from './modes.ts';
import { setModeAsk } from '../pane/model.ts';

const tr = (k: string) => k;

test('six, in the order of the official picker: Auto, Manual, Accept edits, Plan, Bypass permissions, with Don\'t ask last', () => {
  assert.deepEqual([...MODES], ['auto', 'default', 'acceptEdits', 'plan', 'bypassPermissions', 'dontAsk']);
  const menu = modeMenu({ mode: 'acceptEdits', offered: MODES }, tr);
  assert.deepEqual(menu.map((m) => m.id), [...MODES]);
  assert.deepEqual(menu.filter((m) => m.on).map((m) => m.id), ['acceptEdits']);
  assert.ok(menu.every((m) => m.sub === `mode.${m.id}Desc`));
});

test('new-task default: the one most recently used on the computer; if the computer said nothing or said something unrecognized, Auto', () => {
  assert.equal(startMode('plan'), 'plan');
  assert.equal(startMode(undefined), 'auto');
  assert.equal(startMode('whatever'), 'auto');
});

test('the task\'s current mode: the one the window reports itself; when an old computer does not send it, computed from the old levels', () => {
  assert.equal(modeOf({ mode: 'acceptEdits', tier: 'ask' }), 'acceptEdits');
  assert.equal(modeOf({ tier: 'official' }), 'auto');
  assert.equal(modeOf({ tier: 'ask' }), 'default');
  assert.equal(modeOf({ tier: 'auto' }), 'default');
});

test('the old levels for old computers', () => {
  assert.equal(tierFor('auto'), 'official');
  for (const m of ['default', 'acceptEdits', 'plan', 'bypassPermissions', 'dontAsk'] as const) assert.equal(tierFor(m), 'ask');
});

test('the desktop app\'s consent card: reads which mode to set and which task; if it cannot read it, it is not treated as one', () => {
  const params = JSON.stringify({ current_mode: 'default', mode: 'auto', session: '"Tidy up the docs" (auto-generated title), worktree x, last active 2026-12-07 (local_a0612ce6)', session_id: 'local_a0612ce6' });
  assert.deepEqual(setModeAsk(params), { mode: 'auto', name: 'Tidy up the docs' });
  assert.equal(setModeAsk('{"mode":"whatever"}'), null);
  assert.equal(setModeAsk('not json'), null);
  assert.equal(setModeAsk(undefined), null);
});

test('Don\'t ask is listed only for a new computer that reported modes; an old computer that does not report has five', () => {
  assert.deepEqual(offeredModes(undefined), ['auto', 'default', 'acceptEdits', 'plan', 'bypassPermissions']);
  assert.deepEqual(offeredModes({}), ['auto', 'default', 'acceptEdits', 'plan', 'bypassPermissions']);
  assert.deepEqual(offeredModes({ modes: ['dontAsk', 'auto', 'default', 'acceptEdits', 'plan', 'bypassPermissions'] }), [...MODES]);
  assert.deepEqual(modeMenu({ mode: 'auto' }, tr).map((m) => m.id), ['auto', 'default', 'acceptEdits', 'plan', 'bypassPermissions']);
  // The window reported dontAsk itself but the computer did not list it: still listed and ticked, not lost
  assert.deepEqual(modeMenu({ mode: 'dontAsk', offered: offeredModes(undefined) }, tr).filter((m) => m.on).map((m) => m.id), ['dontAsk']);
  assert.equal(modeOf({ mode: 'dontAsk', tier: 'ask' }), 'dontAsk');
  assert.equal(startMode('dontAsk'), 'dontAsk');
});

test('after a task starts, Don\'t ask is greyed out and the description becomes "pick when opening a new task"; one already on Don\'t ask is still ticked and can switch to others', () => {
  const menu = modeMenu({ mode: 'auto', offered: MODES, started: true }, tr);
  const da = menu.find((m) => m.id === 'dontAsk')!;
  assert.equal(da.disabled, true);
  assert.equal(da.sub, 'mode.dontAskStarted');
  assert.ok(menu.filter((m) => m.id !== 'dontAsk').every((m) => !m.disabled));
  const on = modeMenu({ mode: 'dontAsk', offered: MODES, started: true }, tr);
  assert.ok(on.every((m) => !m.disabled));
  assert.equal(on.find((m) => m.id === 'dontAsk')!.sub, 'mode.dontAskDesc');
  // The new-task page is not greyed
  assert.ok(modeMenu({ mode: 'auto', offered: MODES }, tr).every((m) => !m.disabled));
});
