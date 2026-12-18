// Pure push logic
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { androidNeedsAsk, openedKind, openTarget, settledNotifications, shouldAskNotifications, showNotifyRow, type Delivered, type TaskNow } from './logic.ts';

test('only show the notification card when not yet asked', () => {
  assert.equal(shouldAskNotifications('undetermined'), true);
  assert.equal(shouldAskNotifications('granted'), false);
  assert.equal(shouldAskNotifications('denied'), false);
  assert.equal(shouldAskNotifications('unsupported'), false);
});

test('Android only asks from 13', () => {
  assert.equal(androidNeedsAsk(32), false);
  assert.equal(androidNeedsAsk(33), true);
});

test('opened push: only the login notice is recognized (the v2 "new phone awaiting approval" is no longer recognized)', () => {
  assert.equal(openedKind({ kind: 'login_notice' }), 'login_notice');
  assert.equal(openedKind({ kind: 'device_request', approval_id: 'ap_1' }), null);
  assert.equal(openedKind({ kind: 'other' }), null);
  assert.equal(openedKind(null), null);
});

test('the notification row at the top of "Me": only appears when not enabled (denied or never asked)', () => {
  assert.equal(showNotifyRow('denied'), true);
  assert.equal(showNotifyRow('undetermined'), true);
  assert.equal(showNotifyRow('granted'), false);
  assert.equal(showNotifyRow('unsupported'), false);
  assert.equal(showNotifyRow(null), false, 'still checking');
});

test('PU-1 where an opened push goes (five kinds): needs-you and reminder go to Pane, result goes to the task page, quota nearly used goes to usage, login notice checks login notices; unrecognized ones do nothing', () => {
  assert.deepEqual(openTarget({ kind: 'need_you' }), { to: 'pane' });
  assert.deepEqual(openTarget({ kind: 'reminder' }), { to: 'pane' });
  assert.deepEqual(openTarget({ kind: 'result' }), { to: 'tasks' });
  assert.deepEqual(openTarget({ kind: 'quota_low', window: '5h' }), { to: 'usage' });
  assert.deepEqual(openTarget({ kind: 'login_notice' }), { to: 'login_notice' });
  // Morning reminder for Today suggestions (scheduled locally on the phone): tapping opens the Today page
  assert.deepEqual(openTarget({ kind: 'daily' }), { to: 'today' });
  assert.equal(openTarget({ kind: 'device_request' }), null);
  assert.equal(openTarget(null), null);
});

test('"result" and "reminder" with a task id open that task; the rule for auto-dismissing once done', () => {
  assert.deepEqual(openTarget({ kind: 'reminder', task_id: 't_1_d_x' }), { to: 'task', id: 't_1_d_x' });
  assert.deepEqual(openTarget({ kind: 'result', task_id: 't_2' }), { to: 'task', id: 't_2' });
  assert.deepEqual(openTarget({ kind: 'result' }), { to: 'tasks' }, 'an old computer without an id stays as before');
  // A contact message: after decrypting on the device it carries who it is and opens the conversation with him; if not decrypted, go to the contacts page
  assert.deepEqual(openTarget({ kind: 'people_msg', seq: '12', peer: 'a_li' }), { to: 'contact', id: 'a_li' });
  assert.deepEqual(openTarget({ kind: 'people_msg', seq: '12' }), { to: 'contacts' });
  const at = 1_000_000;
  const list: Delivered[] = [
    { id: 'n1', at, pp: { kind: 'need_you' } },
    { id: 'n2', at, pp: { kind: 'reminder', task_id: 'quiet' } },
    { id: 'n3', at, pp: { kind: 'reminder', task_id: 'moved' } },
    { id: 'n4', at, pp: { kind: 'result', task_id: 'seen' } },
    { id: 'n5', at, pp: { kind: 'result', task_id: 'unseen' } },
    { id: 'n6', at, pp: { kind: 'reminder', task_id: 'gone' } },
    { id: 'n7', at, pp: { kind: 'quota_low' } },
  ];
  const tasks: Record<string, TaskNow> = {
    quiet: { busy: true, lastActivity: at - 1, openedAt: 0 },
    moved: { busy: true, lastActivity: at + 5, openedAt: 0 },
    seen: { busy: false, lastActivity: 0, openedAt: at + 9 },
    unseen: { busy: false, lastActivity: 0, openedAt: 0 },
  };
  assert.deepEqual(settledNotifications(list, 0, (id) => tasks[id]).sort(), ['n1', 'n3', 'n4', 'n6']);
  assert.ok(!settledNotifications(list, 2, (id) => tasks[id]).includes('n1'), 'if something still awaits you, do not dismiss "needs you"');
});

test('a contact task: the local reminder carries ask_id and the server push carries a claim ref, and tapping opens that task; with neither it opens the conversation as before', () => {
  assert.deepEqual(openTarget({ kind: 'people_msg', peer: 'a_zhou', ask_id: 'ask_1' }), { to: 'ask', id: 'ask_1', peer: 'a_zhou' });
  const ref = '0123456789abcdef0123456789abcdef';
  assert.deepEqual(openTarget({ kind: 'people_decide', ask: ref }), { to: 'ask', ref });
  // Clone kinds that carry no specific item: go to the home page "Needs you"
  assert.deepEqual(openTarget({ kind: 'people_decide' }), { to: 'pane' });
  assert.deepEqual(openTarget({ kind: 'people_event', ask: 'not-a-ref' }), null);
  // File delivered, price quoted: carries only the mailbox number, and on opening the device matches which conversation it is
  assert.deepEqual(openTarget({ kind: 'people_event', seq: '412' }), { to: 'letter', seq: '412' });
  assert.deepEqual(openTarget({ kind: 'people_msg', peer: 'a_zhou' }), { to: 'contact', id: 'a_zhou' });
});
