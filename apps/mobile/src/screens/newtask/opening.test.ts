// New task "happy submit": tapping goes straight to the conversation page; what "Opening" says at that moment, which task a finished open maps to; multi-select of photos and preview.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { draftText, openedTaskId, openingLine, openingTask, takesMore } from './openingModel.ts';

const here = path.dirname(new URL(import.meta.url).pathname);
const read = (p: string) => readFileSync(path.resolve(here, p), 'utf8');
const qid = (pc: string, id: string) => `${pc}::${id}`;

test('opened: a new task gives a task id, joined into a merged id with that computer; Today gives a window id, and it only counts if it matches', () => {
  assert.equal(openedTaskId({ task_id: 't1' }, 'pcA', () => null, qid), 'pcA::t1');
  assert.equal(openedTaskId({ task_id: 't1' }, '', () => null, qid), 't1');
  assert.equal(openedTaskId({ task_ref: { window: 'w' } }, 'pcA', () => null, qid), null, 'not in the ledger yet: match again on the next sync');
  assert.equal(openedTaskId({ task_ref: { window: 'w' } }, 'pcA', () => 'pcA::t9', qid), 'pcA::t9');
});

test('the "Opening" row: just sent shows a spinner saying the computer is opening, after 5 seconds "Still sending", offline waits to come online, after 30 seconds or a dropped line red text with resend, and a failure shows the reason', () => {
  const sent = { preparing: false, msgId: 'm1' };
  assert.equal(openingLine({ ...sent, preparing: true, msgId: null }, null), 'opening', 'video still compressing: still shows opening');
  assert.equal(openingLine(sent, 'sending'), 'opening');
  assert.equal(openingLine(sent, 'taken'), 'opening');
  assert.equal(openingLine(sent, 'done'), 'opening', 'computer replied started, ledger not there yet');
  assert.equal(openingLine(sent, 'slow'), 'slow');
  assert.equal(openingLine(sent, 'queued'), 'queued');
  assert.equal(openingLine(sent, 'failed'), 'failed');
  assert.equal(openingLine(sent, 'expired'), 'expired');
  assert.equal(openingLine({ ...sent, failed: { outcome: 'not_trusted' } }, 'done'), 'refused');
  assert.equal(openingLine({ preparing: false, msgId: null }, null), 'lost', 'that computer is not connected: nothing was sent at all');
});

test('tapping on the writing page shows a green check at once and goes to the conversation page (with a local id), no more spinning in place waiting for the computer', () => {
  const src = read('./NewTaskScreen.tsx');
  assert.match(src, /openNew\(/);
  assert.match(src, /navigate\('TaskDetail', \{ opening: key/);
  assert.match(src, /haptic\('big'\)/, 'sending a new task is a big event: use that kind');
  assert.doesNotMatch(src, /status=\{openedAt \? 'done' : inFlight \? 'busy'/, 'the round button no longer spins');
  const detail = read('../task/TaskDetailScreen.tsx');
  assert.match(detail, /resendOpening\(o\.key\)/, 'not delivered: send the same one again');
  assert.match(detail, /backToDraft\(o\.key\)/, 'cannot open: back to the writing page, text and images still there');
});

// ---- After sending it is directly the full conversation page ----

test('12-1 no separate transition page: one conversation page from start to finish, not unmounted and redrawn when the task gets a real id', () => {
  const detail = read('../task/TaskDetailScreen.tsx');
  assert.doesNotMatch(detail, /function OpeningTask/, 'the old simplified page without an input box is gone');
  assert.doesNotMatch(detail, /return <OpeningTask/);
  assert.match(detail, /<TaskDetailMain key=\{key \?\? realId\}/, 'the page entered from a new task takes the local id, and stays the same one when the id arrives');
  assert.match(detail, /opening=\{o\}/);
  assert.match(detail, /const task = s\.task \?\? freshTask \?\?/, 'not in the ledger yet: use the copy just sent as this task');
});

test('12-2 what stands for this task in the meantime: the name is the first line of the message, the project is the chosen one, model and depth are those chosen on the new-task page; counted as in progress, window open', () => {
  const at = Date.parse('2026-12-07T10:00:00Z');
  const t = openingTask({ text: 'Fix the line at the top of Home\nRemove the amount', projectName: '261105-PocketPane', at, model: 'fable', effort: 'high' }, 'Fable 5.2');
  assert.deepEqual(t, {
    id: '',
    name: 'Fix the line at the top of Home',
    project: '261105-PocketPane',
    stage: 'doing',
    busy: true,
    window: 'open',
    tier: 'official',
    last_activity: '2026-12-07T10:00:00.000Z',
    started_at: '2026-12-07T10:00:00.000Z',
    model: 'fable',
    model_label: 'Fable 5.2',
    effort: 'high',
  });
  // The computer gave an id, the ledger has not arrived: carry the id (then sending a message goes the usual way)
  assert.equal(openingTask({ taskId: 'pcA::t1', text: 'x', projectName: 'p', at }).id, 'pcA::t1');
  // The new-task page chose no model: do not make one up
  const plain = openingTask({ text: 'x', projectName: 'p', at });
  assert.equal('model' in plain || 'model_label' in plain || 'effort' in plain, false);
  // The project name at the top uses the existing short name (without the leading date id)
  const detail = read('../task/TaskDetailScreen.tsx');
  assert.match(detail, /const sub = \[shortProject\(task\.project\)/);
});

test('12-3 messages written in the meantime: accepted and queued while the computer is still opening; not accepted if it is known not to open or was not sent', () => {
  for (const w of ['opening', 'slow', 'queued'] as const) assert.equal(takesMore(w), true, w);
  for (const w of ['failed', 'expired', 'refused', 'lost'] as const) assert.equal(takesMore(w), false, w);
  const src = read('./opening.ts');
  assert.match(src, /export function queueSay\(/);
  // The task has an id: send in the order written one by one, through the usual sending path, recorded in "Sent by me"
  assert.match(src, /for \(const q of o\.queued\) outbox\.add\(id, \{ msgId: sync\.say\(id, q\.text\), text: q\.text, at: q\.at \}\);/);
  // Already has an id, already known not to open: not accepted
  assert.match(src, /if \(!o \|\| o\.taskId \|\| o\.failed\) return false;/);
  const detail = read('../task/TaskDetailScreen.tsx');
  assert.match(detail, /queueSay\(o\.key, text\)/);
  assert.match(detail, /<QueuedSay /);
});

test('12-4 not a single character lost when going back to the writing page: the first message followed by the ones written in the meantime', () => {
  assert.equal(draftText('Fix Home', [{ text: 'Also remove the amount' }, { text: '  ' }, { text: 'Check dark mode too' }]), 'Fix Home\nAlso remove the amount\nCheck dark mode too');
  assert.equal(draftText('Fix Home', []), 'Fix Home');
  assert.equal(draftText('Fix Home', undefined), 'Fix Home');
});

test('12-5 "Window received it" is not written early: under the first message on the phone only where it got to is shown', () => {
  const detail = read('../task/TaskDetailScreen.tsx');
  const first = detail.slice(detail.indexOf('function FirstSay('), detail.indexOf('function QueuedSay('));
  assert.ok(first.length > 200);
  assert.doesNotMatch(first, /pane\.delivered|<Got |<Received /);
  for (const k of ['detail.notDelivered', 'detail.resend', 'newtask.backToEdit', 'detail.queuedBubble', 'common.stillSending', 'newtask.expired']) assert.ok(first.includes(`'${k}'`), k);
});

test('12-6 the stop on the right means do not open in the meantime: if the computer has an id make it stop, otherwise remember and stop when the reply arrives; unusable items are not listed in the menu', () => {
  const src = read('./opening.ts');
  assert.match(src, /export function cancelOpening\(/);
  assert.match(src, /if \(o\.taskId\) sync\.stop\(o\.taskId\);/);
  assert.match(src, /cancelled\.set\(o\.msgId/);
  assert.match(src, /if \(tid\) sync\.stop\(tid\);/);
  const detail = read('../task/TaskDetailScreen.tsx');
  assert.match(detail, /<RoundAct act="stop" say=\{tr\('task\.stop'\)\} feel="done" onPress=\{\(\) => backToEdit\(true\)\} \/>/);
  assert.match(detail, /opening=\{fresh\}/);
  assert.match(read('../task/MenuSheets.tsx'), /if \(p\.opening\)/);
  for (const l of ['zh-CN', 'en', 'ja', 'ko', 'fr', 'es']) {
    const d = JSON.parse(read(`../../i18n/locales/${l}.json`));
    for (const k of ['openingLater', 'openingQueued']) assert.ok(d.detail?.[k], `${l} detail.${k}`);
  }
});

test('album multi-select with checkmarks (up to 9), a row of square thumbnails above the input box, tap for full screen with swipe and delete', () => {
  const sheet = read('../task/AttachSheet.tsx');
  assert.match(sheet, /selectionLimit: many \? 9 : 1/);
  const strip = read('../task/PickedStrip.tsx');
  assert.match(strip, /pagingEnabled/);
  assert.match(strip, /picked\.remove/);
  // The input box on the new-task page is the shared WriteField (the same in the delegate page and the contact conversation), and the thumbnail row is inside it
  for (const f of ['../../ui/WriteField.tsx', '../task/TaskDetailScreen.tsx']) assert.match(read(f), /<PickedStrip/, f);
  assert.match(read('./NewTaskScreen.tsx'), /<WriteField/);
  for (const l of ['zh-CN', 'en', 'ja', 'ko', 'fr', 'es']) {
    const d = JSON.parse(read(`../../i18n/locales/${l}.json`));
    for (const k of ['open', 'openVideo', 'remove']) assert.ok(d.picked?.[k], `${l} picked.${k}`);
    for (const k of ['backToEdit', 'keptAll']) assert.ok(d.newtask?.[k], `${l} newtask.${k}`);
    assert.ok(d.detail?.stopAsked, `${l} detail.stopAsked`);
  }
});
