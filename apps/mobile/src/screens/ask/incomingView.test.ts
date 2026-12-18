// What each screen of the taking side shows (incomingView.ts): three tiers x each step, computer off, no computer, the other side changes the request, cancels, sends back, asks me to check, accepts what was done first,
// ignored ones come back by themselves, the other side's clone asks and my clone cannot answer. Translates with the real English language file (a missing key throws).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { foldAsk, type AskEvent } from '../../people/ask/fold.ts';
import type { AskRec } from '../../people/ask/book.ts';
import type { AskSelf, TakeMsg } from '../../people/ask/types.ts';
import { trEn as tr } from '../../people/testTr.test-helper.ts';
import { aiTalkCount, beforeWork, boxRowOf, decideOf, incomingView, isIgnored, needsMe, projectOf, whenWord, type InCtx, type PcState, type Tier } from './incomingView.ts';

const S = 'a_sender';
const ME = 'a_me';
const ASK = 'ask_1';
const NOW = new Date(2026, 11, 11, 15, 0).getTime(); // Friday
let n = 0;
const ev = (from: string, body: Record<string, unknown>, at?: number): AskEvent => {
  n += 1;
  return { msg_id: `m_${String(n).padStart(4, '0')}`, server_ms: at ?? n * 1000, from_account: from, body: { schema: 1, ask_id: ASK, role: from === S ? 'sender' : 'taker', by: 'human', ...body } };
};
const ITEMS = [
  { item_id: 'it_1', text: 'Export button is visible in iPad two-column', level: 'must' },
  { item_id: 'it_2', text: 'Exported file name includes date', level: 'must' },
  { item_id: 'it_3', text: 'Export shows progress', level: 'nice' },
];
const brief = (o: Record<string, unknown> = {}) => ev(S, { type: 'ask.brief', title: 'Change the export', one_line: 'fix the export', want: 'w', estimate: '1 hour', due_at: new Date(2026, 11, 14, 18).toISOString(), careful: 'do not touch other pages', items: ITEMS, ...o });
const accept = (o: Record<string, unknown> = {}) => ev(ME, { type: 'ask.accept', ...o });
const deliver = (o: Record<string, unknown> = {}) =>
  ev(ME, { type: 'ask.deliver', summary: 'all done', items: ITEMS.map((x) => ({ item_id: x.item_id, result: 'done', where: `changed ${x.item_id}`, how_verified: 'tried it in the simulator' })), ...o });
const review = (outcome: string, items: Record<string, unknown>[] = [], o: Record<string, unknown> = {}) => ev(S, { type: 'ask.review', outcome, items, ...o });

function rec(events: AskEvent[], self: AskSelf = {}): AskRec {
  return { ask_id: ASK, peer: S, mine: false, events, f: foldAsk(events, { sender: S, taker: ME }), self };
}
const take = (step: string, o: Partial<TakeMsg> = {}): TakeMsg => ({ step, read_version: 1, at: NOW, ...o });
const view = (r: AskRec, o: { tier?: Tier; pc?: PcState; projects?: string[]; pcNames?: Record<string, string>; heardAt?: number } = {}) => {
  const c: InCtx = { r, name: 'Li', tier: o.tier ?? 'me', pc: o.pc ?? 'awake', now: NOW, ...(o.projects ? { projects: o.projects } : {}), ...(o.pcNames ? { pcNames: o.pcNames } : {}), ...(o.heardAt ? { heardAt: o.heardAt } : {}) };
  const v = incomingView(c, tr);
  return { v, box: boxRowOf(c, v, tr) };
};
const acts = (v: ReturnType<typeof view>['v']) => v.rows.map((r) => r.map((b) => b.act));

// ================================================================ small helpers
test('no brief highlights card after finishing: waiting for me to deliver, handed over, accepted, sent back, check, checking or changing; unfinished and cancelled still show it', () => {
  const done = { take: take('wait_deliver', { checks: OK }) };
  const back = [brief(), accept(), deliver(), review('reject', [{ item_id: 'it_2', verdict: 'not_done' }], { note: 'x' })];
  const ask = [brief(), accept(), deliver(), review('needs_evidence', [{ item_id: 'it_2', verdict: 'need_proof' }])];
  const off: [string, AskRec][] = [
    ['waiting for me to deliver', rec([brief(), accept()], done)],
    ['just tapped deliver', rec([brief(), accept()], { ...done, tap: { what: 'deliver', at: NOW, base: 0, sent: true } })],
    ['more changes, being changed', rec([brief(), accept()], { ...done, tap: { what: 'rework', at: NOW, base: 0, sent: true } })],
    ['handed over', rec([brief(), accept(), deliver()])],
    ['accepted', rec([brief(), accept(), deliver(), review('accept')])],
    ['sent back', rec(back)],
    ['sent back, being fixed', rec(back, { take: take('reworking') })],
    ['asked me to check', rec(ask)],
  ];
  for (const [what, r] of off) assert.equal(view(r).v.glance, false, what);
  const on: [string, AskRec][] = [
    ['just arrived', rec([brief()])],
    ['working', rec([brief(), accept()], { take: take('working') })],
    ['cancelled', rec([brief(), accept(), ev(S, { type: 'ask.cancel' })])],
  ];
  for (const [what, r] of on) assert.equal(view(r).v.glance, true, what);
});
test('time of day: only says when, never how long ago', () => {
  assert.equal(whenWord(new Date(2026, 11, 11, 10, 14).getTime(), NOW, tr), 'Today 10:14');
  assert.equal(whenWord(new Date(2026, 11, 10, 21, 5).getTime(), NOW, tr), 'Yesterday 21:05');
  assert.equal(whenWord(new Date(2026, 11, 3, 9, 15).getTime(), NOW, tr), '12/3 09:15');
});

// ================================================================ do it myself: the four smooth screens
test('item arrived: one orange block, the glance the other side wrote, gray numbers, four buttons; the top box turns orange with the accept and look actions, and goes into Needs you', () => {
  const { v, box } = view(rec([brief()]));
  assert.equal(v.kind, 'new');
  assert.equal(v.block?.orange, true);
  assert.equal(v.block?.title, 'Li handed you a task');
  assert.deepEqual(v.block?.lines, ['Accept to start right away. Not sure? Tap Discuss and your clone reads it first, which uses a little of your quota.']);
  assert.equal(v.glance, true);
  assert.equal(v.list.right, '3 items');
  assert.ok(v.list.items.every((x) => x.mark === 'num'));
  assert.equal(v.list.items[2].nice, true);
  assert.deepEqual(acts(v), [['accept', 'discuss'], ['ignore', 'decline']]);
  assert.equal(v.rows[0][0].primary, true);
  assert.equal(v.composer, false, 'the screen waiting on my tap has no composer');
  assert.deepEqual(v.menu, [], 'nothing in the menu before accepting');
  assert.equal(box?.urgent, true);
  assert.equal(box?.line1, 'From Li · Due next Monday');
  assert.equal(box?.title, 'Change the export');
  assert.equal(box?.line3, 'Waiting for you to accept');
  assert.equal(box?.button, 'View');
  assert.ok(needsMe(v));
});
test('item arrived with no deadline: the small text only says the other side entrusted you', () => {
  const { box } = view(rec([brief({ due_at: undefined })]));
  assert.equal(box?.line1, 'From Li');
});
test('which project to start in: the one the computer guessed, the top box small text also leads with the project', () => {
  const { v, box } = view(rec([brief()], { take: take('new', { project: 'couchship', project_sure: true }) }));
  assert.deepEqual(v.project, { name: 'couchship', canChange: true });
  assert.equal(box?.line1, 'couchship · From Li · Due next Monday');
});
test('tapped accept: becomes normal working; top shows the clone working with a progress ring, the list only says how many, three rows, the cost, the composer; the top box white with a progress ring', () => {
  const r = rec([brief(), accept({ project: 'couchship' }), ev(ME, { type: 'ask.progress', text: 'working on it', item_states: { it_1: 'done' } })], { cost: { cost_usd: 0.214, at: NOW }, take: take('working', { project: 'couchship' }) });
  const { v, box } = view(r);
  assert.equal(v.kind, 'working');
  assert.deepEqual(v.block, { orange: false, title: 'Your clone is on it', lines: ['1 done, 2 to go'], progress: { done: 1, total: 3 } });
  assert.equal(v.list.right, '3 items');
  assert.deepEqual(v.list.items.map((x) => x.mark), ['done', 'open', 'open']);
  assert.equal(v.links, 'all');
  assert.equal(v.cost, 'Your clone spent $0.21 on this (at API prices)');
  assert.equal(v.composer, true);
  assert.deepEqual(v.menu, ['giveup', 'profile']);
  assert.equal(box?.urgent, false);
  assert.deepEqual(box?.progress, { done: 1, total: 3 });
  assert.equal(box?.line1, 'couchship · From Li · Your clone is on it');
  assert.equal(box?.button, undefined);
  assert.ok(!needsMe(v));
});
test('done, waiting for me to deliver: one orange block, progress ring 3/3, two buttons, no composer; the top box turns orange', () => {
  const r = rec([brief(), accept()], { take: take('wait_deliver', { delivery: { items: ITEMS.map((x) => ({ item_id: x.item_id, result: 'done', where: 'w', how_verified: 'tried it in the simulator' })) }, checks: ITEMS.map((x) => ({ item_id: x.item_id, verdict: 'ok' })) }) });
  const { v, box } = view(r);
  assert.equal(v.kind, 'wait_deliver');
  assert.equal(v.block?.title, 'Done. Ready for you to deliver');
  assert.deepEqual(v.block?.lines, ['Your clone checked each item: all 3 are done. It goes to Li only when you tap.']);
  assert.deepEqual(v.block?.progress, { done: 3, total: 3 });
  assert.equal(v.list.right, '3 items');
  assert.ok(v.list.items.every((x) => x.mark === 'done' && x.detail?.how === 'tried it in the simulator'));
  assert.deepEqual(acts(v), [['deliver'], ['more']]);
  assert.equal(v.rows[0][0].label, 'Deliver to Li');
  assert.equal(v.composer, false);
  assert.equal(box?.line3, 'Done. Ready for you to deliver');
  assert.equal(box?.urgent, true);
});
test('an unchecked delivery item reads as not yet known whether it works, and the UI never shows the word for unverified', () => {
  const r = rec([brief(), accept(), deliver({ items: [{ item_id: 'it_1', result: 'unknown', where: 'a', how_verified: 'not verified' }, { item_id: 'it_2', result: 'done', where: 'b', how_verified: '' }, { item_id: 'it_3', result: 'done', where: 'c', how_verified: 'ran it' }] })]);
  const { v } = view(r);
  assert.equal(v.list.items[0].detail?.how, 'not verified');
  assert.equal(v.list.items[1].detail?.how, 'Not sure yet if it works');
  assert.equal(v.list.items[2].detail?.how, 'ran it');
  assert.equal(v.list.items[0].mark, 'open');
});

// ================================================================ discuss the request
test('tapped discuss the request with no reply yet: white spinner while the clone reads, the four buttons remain', () => {
  const r = rec([brief()], { tap: { what: 'discuss', at: NOW, sent: true } });
  const { v, box } = view(r);
  assert.equal(v.kind, 'reading');
  assert.equal(v.block?.orange, false);
  assert.equal(v.block?.spin, true);
  assert.equal(v.block?.title, 'Your clone is reading');
  assert.equal(acts(v).flat().length, 4);
  assert.equal(box?.spinning, true);
  assert.equal(box?.urgent, false);
});
test('computer asleep while discussing the request: no spinner; with no computer say OpenPeas must be installed', () => {
  const r = rec([brief()], { tap: { what: 'discuss', at: NOW, sent: false } });
  const asleep = view(r, { pc: 'asleep' }).v;
  assert.equal(asleep.block?.title, 'Computer asleep. Reading resumes when it wakes');
  assert.equal(asleep.block?.spin, false);
  const none = view(r, { pc: 'none' }).v;
  assert.equal(none.block?.title, 'Install OpenPeas on a computer so your clone can read it');
});
test('read with mismatches: orange, two sentences per spot, drafted message, three buttons (send / accept directly / decline), no glance and no list', () => {
  const mm = [{ item_id: 'it_1', theirs: 'put the button top right', mine: 'there is already a share button top right' }, { theirs: 'file name includes the date', mine: 'the file name is fixed right now' }];
  const r = rec([brief()], { take: take('discuss', { mismatches: mm, words: { about: 'discuss', text: 'There is already a share button top right. Can it go on the left?' } }) });
  const { v, box } = view(r);
  assert.equal(v.kind, 'differ');
  assert.equal(v.block?.title, 'Your clone read it. 2 things don’t match');
  assert.deepEqual(v.places?.list, mm);
  assert.equal(v.places?.withMine, true);
  assert.equal(v.places?.right, '2');
  assert.equal(v.words?.text, 'There is already a share button top right. Can it go on the left?');
  assert.equal(v.words?.head, 'A draft for you to send Li');
  assert.deepEqual(acts(v), [['sendWords'], ['acceptDirect', 'decline']]);
  assert.equal(v.glance, false);
  assert.equal(box?.urgent, true);
});
test('tapped change it with no reply: the drafted-message block is drafting', () => {
  const r = rec([brief()], { take: take('discuss', { mismatches: [{ theirs: 'a', mine: 'b' }], words: { about: 'discuss' } }), tap: { what: 'words', about: 'discuss', text: 'be polite', at: NOW + 1, sent: true } });
  const { v } = view(r);
  assert.equal(v.words?.busy, true);
  assert.equal(v.words?.text, null);
});
test('read and everything matches: orange, composer, two buttons with accept on the right', () => {
  const { v } = view(rec([brief()], { take: take('discuss') }));
  assert.equal(v.kind, 'all_fit');
  assert.equal(v.block?.title, 'Your clone read it. Everything matches');
  assert.deepEqual(acts(v), [['decline', 'accept']]);
  assert.equal(v.composer, true);
});
test('message sent: white waiting for them to reply, one button accept directly first, the mismatch count stays, composer', () => {
  const r = rec([brief()], { take: take('discussed', { mismatches: [{ theirs: 'a', mine: 'b' }] }) });
  const { v, box } = view(r);
  assert.equal(v.kind, 'discussed');
  assert.equal(v.block?.orange, false);
  assert.equal(v.block?.small?.act, 'acceptDirect');
  assert.equal(v.block?.small?.label, 'Don’t wait, just accept');
  assert.equal(v.places?.head, 'About this one');
  assert.equal(v.composer, true);
  assert.equal(box?.urgent, false);
  assert.equal(box?.line3, 'Waiting for Li');
});
test('they replied and changed the brief to version 2: orange with the original words, orange text under the changed item, back to four buttons; top box says they replied', () => {
  const r = rec(
    [
      brief(),
      ev(ME, { type: 'ask.question', question_id: 'q1', text: 'Can it go on the left?', by: 'human' }),
      ev(S, { type: 'ask.answer', question_id: 'q1', text: 'Left is fine' }),
      ev(S, { type: 'ask.revise', items: [{ item_id: 'it_1', text: 'Put the export button top left', level: 'must' }, ITEMS[1], ITEMS[2]] }),
    ],
    { take: take('answered', { read_version: 2 }), seen_version: 1 },
  );
  const { v, box } = view(r);
  assert.equal(v.kind, 'answered');
  assert.equal(v.block?.quote, 'Left is fine');
  assert.deepEqual(v.block?.tail, ['The brief was updated to version 2 based on this.']);
  assert.equal(v.list.items[0].note?.text, 'Changed in version 2. Before: Export button is visible in iPad two-column');
  assert.equal(v.list.items[0].note?.orange, true);
  assert.equal(v.list.items[1].note, undefined);
  assert.equal(acts(v).flat().length, 4);
  assert.equal(v.banner, undefined, 'this screen itself says it was changed, no extra line');
  assert.equal(box?.line3, 'Li replied');
});
test('a reply from the other side always gives the replied screen, original words taken by answer_msg_id; if not found use their own last line', () => {
  const said = ev(S, { type: 'ask.answer', question_id: 'q', text: 'Put it left' });
  const later = ev(S, { type: 'ask.question', question_id: 'q2', by: 'clone', text: 'clone question does not count' });
  const r = rec([brief(), said, later], { take: take('answered', { answer_msg_id: said.msg_id }) });
  const { v } = view(r);
  assert.equal(v.kind, 'answered');
  assert.equal(v.block?.title, 'Li replied');
  assert.equal(v.block?.quote, 'Put it left');
  assert.equal(v.places, undefined, 'the old mismatch was already cleared by the computer, not written again');
  // No matching number: look for the last line they said themselves about this item (the clone's words do not count)
  const r2 = rec([brief(), said, later], { take: take('answered', { answer_msg_id: 'm_nope' }) });
  assert.equal(view(r2).v.block?.quote, 'Put it left');
  // Before accepting, "Li replied" also gives the "Full brief" row
  assert.equal(v.links, 'brief');
});

// ================================================================ clone receives
test('clone receives: the clone is asking, white, does not call me, top box spins; only one line the other side wrote', () => {
  const r = rec([brief()], { take: take('asking', { mismatches: [{ theirs: 'put the button top right', question: 'Which column is top right?' }] }) });
  const { v, box } = view(r, { tier: 'receive' });
  assert.equal(v.kind, 'talking');
  assert.equal(v.block?.title, 'Your clone is going over it with Li’s side');
  assert.equal(v.places?.withMine, false);
  assert.equal(v.asked, 'Which column is top right?');
  assert.equal(v.aiNote, true);
  assert.equal(acts(v).flat().length, 4, 'I can tap directly without waiting');
  assert.equal(box?.urgent, false);
  assert.equal(box?.spinning, true);
  assert.equal(box?.line3, 'Your clone is checking details');
  assert.ok(!needsMe(v));
});
test('clone receives: matched and waiting for my accept, the orange block changes wording', () => {
  const r = rec([brief(), ev(ME, { type: 'ask.ack', by: 'clone', restated: '…', plan: { ready: true } })], { take: take('wait_accept') });
  const { v, box } = view(r, { tier: 'receive' });
  assert.equal(v.kind, 'new_clone');
  assert.deepEqual(v.block?.lines, ['Your clone went over it with Li’s side. Below is the agreed version.']);
  assert.equal(box?.urgent, true);
});
test('clone receives: computer asleep and the clone has not read, one line on the item card; with no computer every tier says the app must be installed', () => {
  assert.equal(view(rec([brief()]), { tier: 'receive', pc: 'asleep' }).v.trouble?.text, 'Computer asleep. Reading resumes when it wakes');
  assert.equal(view(rec([brief()]), { tier: 'me', pc: 'asleep' }).v.trouble, undefined, 'do it myself: the clone does not read at all');
  assert.equal(view(rec([brief()]), { tier: 'me', pc: 'none' }).v.trouble?.text, 'Install OpenPeas on a computer so your clone can read it');
  // Manual accept also works with no computer
  assert.deepEqual(acts(view(rec([brief()]), { pc: 'none' }).v)[0], ['accept', 'discuss']);
});
test('no computer: after accepting I do it myself and tap deliver myself', () => {
  const { v } = view(rec([brief(), accept()]), { pc: 'none' });
  assert.equal(v.trouble, undefined);
  assert.equal(v.block?.title, 'You’re doing this one');
  assert.equal(v.block?.lines[1], 'Install OpenPeas on a computer so your clone can do it. If you finish it yourself, tap “Deliver to Li”');
  assert.deepEqual(acts(v), [['deliverByHand']]);
});
test('clone receives: after finishing the clone delivered directly, white, one button for I looked and it is fine; once tapped it turns gray text', () => {
  const evs = [brief(), accept(), deliver({ by: 'clone' })];
  const { v, box } = view(rec(evs), { tier: 'receive' });
  assert.equal(v.kind, 'clone_delivered');
  assert.equal(v.block?.title, 'Done. Your clone delivered it to Li');
  assert.equal(v.block?.small?.act, 'seenOk');
  assert.equal(box?.line3, 'Done. Your clone delivered it');
  assert.equal(box?.urgent, false);
  const seen = view(rec([...evs, ev(ME, { type: 'ask.seen_ok' })]), { tier: 'receive' }).v;
  assert.equal(seen.block?.small, undefined);
  assert.equal(seen.block?.smallDone, 'You checked it');
});
test('clone receives: something unsure stops and waits for me, orange, that item an empty circle with orange text saying where unsure, sorted first', () => {
  const r = rec([brief(), accept()], { take: take('wait_deliver', { held: 'unsure', delivery: { items: ITEMS.map((x) => ({ item_id: x.item_id, result: 'done', where: 'w', how_verified: 'h' })) }, checks: [{ item_id: 'it_1', verdict: 'ok' }, { item_id: 'it_2', verdict: 'doubt', note: 'not sure about the date format' }, { item_id: 'it_3', verdict: 'ok' }] }) });
  const { v } = view(r, { tier: 'receive' });
  assert.equal(v.kind, 'unsure');
  assert.equal(v.block?.title, '2 done, 1 not sure yet. Take a look');
  assert.equal(v.list.items[0].item_id, 'it_2', 'the unsure one goes first');
  assert.equal(v.list.items[0].mark, 'open');
  assert.deepEqual(v.list.items[0].note, { text: 'not sure about the date format', orange: true });
  assert.deepEqual(acts(v), [['deliver'], ['more']]);
});
test('clone receives: if everything was done it does not stop (the computer delivers itself), this screen is still working', () => {
  const r = rec([brief(), accept()], { take: take('wait_deliver', { checks: ITEMS.map((x) => ({ item_id: x.item_id, verdict: 'ok' })) }) });
  assert.equal(view(r, { tier: 'receive' }).v.kind, 'working');
});

// ================================================================ clone receives and works directly
test('third tier: started directly without my tap, white, one button to stop because it cannot be done; top box white with a progress ring', () => {
  const r = rec([brief(), accept({ by: 'clone' })], { take: take('working', { untapped: true, project: 'couchship' }) });
  const { v, box } = view(r, { tier: 'receive_work' });
  assert.equal(v.kind, 'untapped');
  assert.equal(v.block?.title, 'Started without waiting for you');
  assert.equal(v.block?.lines[0], 'You chose “Clone replies and does the work” for Li. Your clone and Li’s clone compared notes and understand it the same way.');
  assert.equal(v.block?.small?.act, 'giveup');
  assert.equal(box?.urgent, false);
  assert.ok(box?.progress);
});
test('third tier: a mismatch, the clone goes to ask and does not start; two sentences, what your clone asked, composer', () => {
  const mm = [{ theirs: 'put it top right', mine: 'top right has share', question: 'Can it go on the left?' }];
  const { v, box } = view(rec([brief()], { take: take('asking', { mismatches: mm }) }), { tier: 'receive_work' });
  assert.equal(v.kind, 'asking3');
  assert.equal(v.block?.title, '1 thing doesn’t match. Your clone is asking Li’s side');
  assert.equal(v.places?.withMine, true);
  assert.equal(v.asked, 'Can it go on the left?');
  assert.equal(v.composer, true);
  assert.equal(box?.line3, 'Your clone is asking Li’s side');
  assert.equal(box?.urgent, false);
});
test('third tier: unsure which project to start in, orange, one project per row (guess first), Start in X; top box says go choose', () => {
  const r = rec([brief()], { take: take('wait_project', { project: 'couchship', projects: [{ name: 'couchship', device_id: 'pc1' }, { name: 'website', device_id: 'pc2' }] }) });
  const { v, box } = view(r, { tier: 'receive_work' });
  assert.equal(v.kind, 'where');
  assert.equal(v.block?.title, 'Your clone isn’t sure which project to open this in');
  assert.deepEqual(v.pick?.options.map((x) => x.name), ['couchship', 'website']);
  assert.equal(v.pick?.chosen, 'couchship');
  assert.equal(box?.button, 'Pick');
  assert.ok(needsMe(v));
  // Tapped "Do not start, leave it for now": back to the first screen of the "do it myself" tier
  const off = view({ ...r, self: { ...r.self, tap: { what: 'put_off', at: NOW + 1, sent: true } } }, { tier: 'me' }).v;
  assert.equal(off.kind, 'new');
});

// ================================================================ after delivery
test('handed over: white, handed over and waiting for their review, composer; top box white waiting for their review', () => {
  const { v, box } = view(rec([brief(), accept(), deliver()]));
  assert.equal(v.kind, 'delivered');
  assert.equal(v.block?.title, 'Delivered to Li. Waiting for Li to review');
  assert.equal(v.list.right, '3/3 done');
  assert.equal(v.composer, true);
  assert.equal(box?.line3, 'Waiting for Li to review');
  assert.equal(box?.urgent, false);
});
test('the other side accepted: white accepted, a gray line under the cost; nothing at the bottom; top box closed', () => {
  const { v, box } = view(rec([brief(), accept(), deliver(), review('accept')]));
  assert.equal(v.kind, 'taken');
  assert.equal(v.after, 'Find finished tasks later under “Finished” in Li’s profile.');
  assert.equal(v.composer, false);
  assert.equal(v.rows.length, 0);
  assert.equal(box, null);
});
test('the other side accepted what was done first: accepted 2, the moved item says it moved to the new one, one row in the block goes into the newly opened one', () => {
  const evs = [brief(), accept(), deliver(), review('accept_partial', [{ item_id: 'it_1', verdict: 'ok' }, { item_id: 'it_2', verdict: 'ok' }, { item_id: 'it_3', verdict: 'moved' }], { spinoff_ask_id: 'ask_2' })];
  const { v, box } = view(rec(evs));
  assert.equal(v.kind, 'partial');
  assert.equal(v.block?.title, 'Li accepted 2 finished items');
  assert.equal(v.list.right, '2 accepted');
  assert.equal(v.list.items[2].mark, 'moved');
  assert.equal(v.list.items[2].note?.text, 'Moved to the new task');
  assert.equal(v.block?.spinoff?.ask_id, 'ask_2');
  assert.equal(box, null);
});
test('the other side asked me to check: orange, that item an orange question mark with their unsure note, one button to let your clone check, no composer', () => {
  const r = rec([brief(), accept(), deliver(), review('needs_evidence', [{ item_id: 'it_1', verdict: 'need_proof', note: 'no iPad screenshot seen' }])]);
  const { v, box } = view(r);
  assert.equal(v.kind, 'evidence');
  assert.equal(v.block?.title, 'Li asked you to check 1 item');
  assert.equal(v.list.right, '3 items');
  assert.equal(v.list.items[0].mark, 'ask');
  assert.deepEqual(v.list.items[0].note, { text: 'Li isn’t sure: no iPad screenshot seen', orange: true });
  assert.deepEqual(acts(v), [['goCheck']]);
  assert.equal(v.composer, false);
  assert.equal(box?.line3, 'Li asked you to check 1 item');
  assert.equal(box?.urgent, true);
});
test('the other side sent it back: orange, with the original words, that item an empty circle, one button to let your clone change it', () => {
  const r = rec([brief(), accept(), deliver(), review('reject', [{ item_id: 'it_2', verdict: 'not_done' }], { note: 'the date in the file name needs year-month-day' })]);
  const { v, box } = view(r);
  assert.equal(v.kind, 'rejected');
  assert.equal(v.block?.title, 'Li sent back 1 item');
  assert.equal(v.block?.quote, 'the date in the file name needs year-month-day');
  assert.deepEqual(v.block?.progress, { done: 2, total: 3 });
  assert.equal(v.list.items[0].item_id, 'it_2', 'the sent-back one goes first');
  assert.equal(v.list.items[0].mark, 'open');
  assert.equal(v.list.items[0].note?.text, 'Sent back by Li');
  assert.deepEqual(acts(v), [['goFix']]);
  assert.equal(box?.line3, 'Li sent back 1 item');
});
test('tapped let the clone check: white at once, spinner, only how many done on the right, composer, stop changing; top box white', () => {
  const evs = [brief(), accept(), deliver(), review('needs_evidence', [{ item_id: 'it_1', verdict: 'need_proof', note: 'no iPad screenshot seen' }])];
  const { v, box } = view(rec(evs, { tap: { what: 'rework', at: NOW + 1, sent: true } }));
  assert.equal(v.kind, 'checking');
  assert.equal(v.block?.spin, true);
  assert.equal(v.block?.lines[0], 'Checking what Li isn’t sure about: no iPad screenshot seen.');
  assert.equal(v.block?.small, undefined, 'the computer has not started checking, so there is nothing to stop');
  assert.equal(view(rec(evs, { take: take('reworking'), tap: { what: 'rework', at: NOW + 1, base: NOW, sent: true } })).v.block?.small?.act, 'stopRework');
  assert.equal(v.list.right, '2/3 done');
  assert.equal(v.list.items[0].note?.text, 'Your clone is checking');
  assert.equal(v.list.items[0].note?.orange, false);
  assert.equal(v.composer, true);
  assert.equal(box?.urgent, false);
  assert.equal(box?.line3, 'Your clone is checking');
  // Computer asleep
  assert.equal(view(rec(evs, { tap: { what: 'rework', at: NOW + 1, sent: false } }), { pc: 'asleep' }).v.block?.title, 'Computer asleep. Checking resumes when it wakes');
});
test('tapped let the clone change: with the original words and a line saying you see it first once changed', () => {
  const evs = [brief(), accept(), deliver(), review('reject', [{ item_id: 'it_2', verdict: 'not_done' }], { note: 'needs year-month-day' })];
  const { v } = view(rec(evs, { take: take('reworking', { rework: { kind: 'reject', items: ['it_2'] } }) }));
  assert.equal(v.kind, 'fixing');
  assert.equal(v.block?.quote, 'needs year-month-day');
  assert.deepEqual(v.block?.tail, ['You’ll see it first. It goes to Li only when you tap.']);
  assert.equal(v.list.items[0].item_id, 'it_2');
  assert.equal(v.list.items[0].note?.text, 'Your clone is fixing');
});
test('changed and waiting for me to redeliver: orange, redeliver and needs changes; the changed item gets gray text saying changed this time', () => {
  const evs = [brief(), accept(), deliver(), review('reject', [{ item_id: 'it_2', verdict: 'not_done' }], { note: 'needs year-month-day' })];
  const delivery = { summary: 'Your clone changed the file name to year-month-day.', items: ITEMS.map((x) => ({ item_id: x.item_id, result: 'done', where: x.item_id === 'it_2' ? 'file name changed to year-month-day' : 'w', how_verified: 'h' })) };
  const { v, box } = view(rec(evs, { take: take('wait_deliver', { delivery, checks: ITEMS.map((x) => ({ item_id: x.item_id, verdict: 'ok' })) }) }));
  assert.equal(v.kind, 'redo_ready');
  assert.equal(v.block?.title, 'Fixed. Ready for you to deliver again');
  assert.deepEqual(v.block?.lines, ['It goes to Li only when you tap.']);
  assert.equal(v.block?.did, 'Your clone changed the file name to year-month-day.', 'what was changed this time goes in the orange block (the redo sample)');
  assert.equal(v.sending, undefined);
  assert.equal(v.glance, false, 'after finishing, the brief highlights are not shown');
  assert.deepEqual(acts(v), [['redeliver'], ['more']]);
  assert.equal(v.rows[0][0].label, 'Deliver to Li again');
  assert.deepEqual(v.block?.progress, { done: 3, total: 3 });
  assert.deepEqual(v.list.items[0].note, { text: 'Changed this time: file name changed to year-month-day', orange: false });
  assert.equal(box?.line3, 'Fixed. Ready to deliver again');
  assert.equal(box?.urgent, true);
});
test('checked and cannot be done: orange, this item cannot be done, the reason, tell them or deliver anyway', () => {
  const evs = [brief(), accept(), deliver(), review('needs_evidence', [{ item_id: 'it_1', verdict: 'need_proof' }])];
  const { v } = view(rec(evs, { take: take('wait_deliver', { checks: [{ item_id: 'it_1', verdict: 'missing', note: 'I have no iPad, cannot take the screenshot' }] }) }));
  assert.equal(v.kind, 'cant');
  assert.equal(v.block?.title, 'Your clone checked, and this one can’t be done');
  assert.deepEqual(v.block?.lines, ['I have no iPad, cannot take the screenshot', 'Let Li know?']);
  assert.deepEqual(acts(v), [['tellCannot'], ['deliverAsIs']]);
});
test('redelivered: delivered again', () => {
  const evs = [brief(), accept(), deliver(), review('reject', [{ item_id: 'it_2', verdict: 'not_done' }]), deliver()];
  const { v } = view(rec(evs));
  assert.equal(v.kind, 'resent');
  assert.equal(v.block?.title, 'Delivered to Li again. Waiting for review');
});
test('sent back or asked to check: every tier waits for my tap to change or check; while the computer is changing the two clone-receives tiers do not write delivered after you tap', () => {
  const evs = [brief(), accept(), deliver({ by: 'clone' }), review('reject', [{ item_id: 'it_2', verdict: 'not_done' }], { note: 'needs year-month-day' })];
  for (const tier of ['me', 'receive', 'receive_work'] as Tier[]) {
    const { v, box } = view(rec(evs, { take: take('wait_rework') }), { tier });
    assert.equal(v.kind, 'rejected', tier);
    assert.deepEqual(acts(v), [['goFix']]);
    assert.equal(box?.urgent, true);
  }
  const { v } = view(rec(evs, { take: take('reworking') }), { tier: 'receive' });
  assert.equal(v.kind, 'fixing');
  assert.deepEqual(v.block?.tail, [], 'if the clone verified every item, redeliver directly, and do not write "delivered after you tap"');
});

// ================================================================ concluded, change request, ignored
test('the other side cancelled: white, the task stopped file kept, three rows remain, top box closed', () => {
  const { v, box } = view(rec([brief(), accept(), ev(S, { type: 'ask.cancel' })]));
  assert.equal(v.kind, 'cancelled');
  assert.equal(v.block?.title, 'Li canceled this');
  assert.deepEqual(v.block?.lines, ['The task on your computer stopped. Changed files are still there, and you decide whether to keep them.']);
  assert.equal(v.links, 'all');
  assert.equal(box, null);
});
test('I stopped: you stopped this item, the changed files are still in the task on the computer', () => {
  const { v } = view(rec([brief(), accept(), ev(ME, { type: 'ask.giveup' })]));
  assert.equal(v.kind, 'stopped');
  assert.deepEqual(v.block?.lines, ['Changed files are still in the task on your computer.']);
});
test('I declined: the words said are carried, the list goes back to numbers, no three rows', () => {
  const { v } = view(rec([brief(), ev(ME, { type: 'ask.decline', reason: 'this week is full' })]));
  assert.equal(v.kind, 'declined');
  assert.equal(v.block?.quote, 'this week is full');
  assert.equal(v.links, 'brief');
  assert.ok(v.list.items.every((x) => x.mark === 'num'));
});
test('the other side changed the request: a light orange line at the top says version 2, no longer shown once seen', () => {
  const evs = [brief(), accept(), ev(S, { type: 'ask.revise', items: [ITEMS[0], ITEMS[1]] })];
  assert.equal(view(rec(evs, { seen_version: 1 })).v.banner, 'Li changed the brief. This is version 2');
  assert.equal(view(rec(evs, { seen_version: 2 })).v.banner, undefined);
  // One I changed myself (recorded by my clone for me) does not appear
  const mine = [brief(), accept(), ev(ME, { type: 'ask.revise', items: [ITEMS[0]] })];
  assert.equal(view(rec(mine)).v.banner, undefined);
});
test('ignored: top box closed, not in Needs you; opened from the profile page it says you ignored this item, with no ignore button', () => {
  const at = new Date(2026, 11, 11, 10, 14).getTime();
  const r = rec([brief()], { ignored: true, ignored_at: at });
  const { v, box } = view(r);
  assert.equal(box, null);
  assert.equal(v.kind, 'ignored_open');
  assert.deepEqual(v.block?.lines, ['Li still sees it as waiting for you. Ignored: Today 10:14.']);
  assert.deepEqual(acts(v), [['accept'], ['discuss', 'decline']]);
  assert.ok(isIgnored(r));
});
test('an ignored item: they speak about it again or change the brief, it comes back by itself', () => {
  const evs = [brief({}), ev(S, { type: 'ask.revise', items: [ITEMS[0]] }, 9_000_000)];
  const r = rec(evs, { ignored: true, ignored_at: 5_000_000 });
  assert.equal(isIgnored(r), false);
  const { v, box } = view(r);
  assert.equal(v.kind, 'new');
  assert.equal(box?.urgent, true);
  // Activity from before ignoring does not count
  assert.equal(isIgnored(rec(evs, { ignored: true, ignored_at: 10_000_000 })), true);
});

// ================================================================ the other side's clone asks, my clone cannot answer
test('waiting on you: the lines the other clone asked that my clone passed to me; answered ones go into You decided', () => {
  const evs = [
    brief(),
    accept(),
    ev(S, { type: 'ask.question', question_id: 'q1', by: 'clone', text: 'Should the screenshot include the status bar?', options: ['Include', 'Skip'], about_item_id: 'it_1' }),
    ev(ME, { type: 'ask.escalate', question_id: 'q1', by: 'clone' }),
    ev(S, { type: 'ask.question', question_id: 'q2', by: 'clone', text: 'my clone answered this' }),
    ev(ME, { type: 'ask.answer', question_id: 'q2', by: 'clone', text: 'answered' }),
    ev(S, { type: 'ask.question', question_id: 'q3', by: 'clone', text: 'asking the person', to: 'human' }),
  ];
  const r = rec(evs);
  assert.deepEqual(decideOf(r.f).map((q) => q.question_id), ['q1', 'q3']);
  const { v } = view(r);
  assert.deepEqual(v.decide.map((q) => q.question_id), ['q1', 'q3']);
  assert.deepEqual(v.decided, []);
  const done = rec([...evs, ev(ME, { type: 'ask.answer', question_id: 'q1', text: 'Include' })]);
  assert.deepEqual(view(done).v.decide.map((q) => q.question_id), ['q3']);
  assert.deepEqual(view(done).v.decided.map((q) => q.question_id), ['q1']);
});

// ================================================================ background clone has a problem
test('background clone has a problem: quota used up writes the reset time, a failed read can be retried; not counted as needing my decision', () => {
  const quota = rec([brief(), accept()], { ai: { outcome: 'quota', resets_at: new Date(2026, 11, 11, 21, 0).toISOString(), at: NOW } });
  const v1 = view(quota).v;
  assert.equal(v1.trouble, undefined, 'written in the top block, no separate line');
  assert.equal(v1.block?.title, 'Your clone is on it');
  assert.equal(v1.block?.lines[1], 'Out of usage. Resumes 21:00');
  // Resumes only tomorrow: must not be written as today (sent-back item 1)
  const tmr = view(rec([brief(), accept()], { ai: { outcome: 'quota', resets_at: new Date(2026, 11, 12, 6, 0).toISOString(), at: NOW } })).v;
  assert.equal(tmr.block?.lines[1], 'Out of usage. Resumes tomorrow at 06:00');
  const later = view(rec([brief(), accept()], { ai: { outcome: 'quota', resets_at: new Date(2026, 11, 15, 6, 0).toISOString(), at: NOW } })).v;
  assert.equal(later.block?.lines[1], 'Out of usage. Resumes 12/15 at 06:00');
  // The two screens where it is reading or checking with the other side also write it (item 3)
  const reading = view(rec([brief()], { take: take('discussing'), ai: { outcome: 'quota', at: NOW } })).v;
  assert.equal(reading.kind, 'reading');
  assert.equal(reading.trouble?.text, 'Out of usage. Resumes when it resets');
  assert.equal(reading.block?.spin, false, 'no spinner when the quota is used up');
  const talking = view(rec([brief()], { take: take('asking'), ai: { outcome: 'quota', at: NOW } }), { tier: 'receive' }).v;
  assert.equal(talking.kind, 'talking');
  assert.ok(talking.trouble);
  assert.ok(!needsMe(v1));
  const failed = view(rec([brief()], { ai: { outcome: 'failed', at: NOW } }), { tier: 'receive' }).v;
  assert.deepEqual(failed.trouble, { text: 'Couldn’t read it. Tap to try again', retry: true });
  const start = view(rec([brief(), accept()], { take: take('start_failed') })).v;
  assert.deepEqual(start.trouble, { text: 'Couldn’t start on your computer. Tap to try again', retry: true });
});
test('computer asleep: accepted but not started writes it will start when awake; working writes computer asleep, will continue when awake, with a progress ring, top box gray text', () => {
  const v0 = view(rec([brief(), accept()]), { pc: 'asleep' }).v;
  assert.equal(v0.block?.title, 'Computer asleep. Work starts when it wakes');
  const r = rec([brief(), accept(), ev(ME, { type: 'ask.progress', item_states: { it_1: 'done' } })], { take: take('working') });
  const { v, box } = view(r, { pc: 'asleep' });
  assert.equal(v.block?.title, 'Computer asleep. Work is paused');
  assert.deepEqual(v.block?.progress, { done: 1, total: 3 });
  assert.equal(box?.line3, 'Computer asleep. Work is paused');
});

// ================================================================ others
test('project, how many lines the clones matched, not started yet', () => {
  const r = rec([brief(), ev(ME, { type: 'ask.ack', by: 'clone' }), ev(S, { type: 'ask.question', question_id: 'q', by: 'clone', text: 'x' }), ev(ME, { type: 'ask.answer', question_id: 'q', by: 'clone', text: 'y' }), accept({ project: 'p' })]);
  assert.equal(projectOf(r), 'p');
  assert.equal(aiTalkCount(r.f), 3);
  assert.equal(beforeWork('clarifying'), true);
  assert.equal(beforeWork('working'), false);
});

// ================================================================ extras added per protocol section 6
test('the window wants to ask the other side a line and waits for my nod: orange, that line, send to them; tapped change it drafts', () => {
  const r = rec([brief(), accept()], { take: take('working', { words: { about: 'question', text: 'Should the screenshot include the status bar?', question_id: 'q_1' } }) });
  const { v, box } = view(r);
  assert.equal(v.kind, 'ask_held');
  assert.equal(v.block?.title, 'Your clone wants to ask Li something. Waiting for your OK');
  assert.equal(v.words?.text, 'Should the screenshot include the status bar?');
  assert.deepEqual(acts(v), [['sendQuestion']]);
  // A light "Do not ask" in the block
  assert.deepEqual([v.block?.small?.act, v.block?.small?.label], ['dropQuestion', 'Don’t ask']);
  assert.equal(v.composer, false);
  assert.equal(box?.urgent, true);
  const editing = view({ ...r, self: { ...r.self, tap: { what: 'words', about: 'question', text: 'shorter', at: NOW + 1, sent: true } } }).v;
  assert.equal(editing.words?.busy, true);
  // Tapped "Send to Li": no longer hanging
  assert.notEqual(view({ ...r, self: { ...r.self, tap: { what: 'send_question', question_id: 'q_1', at: NOW + 1, base: NOW, sent: true } } }).v.kind, 'ask_held');
  // Tapped "Do not ask": this block closes on the spot
  assert.notEqual(view({ ...r, self: { ...r.self, tap: { what: 'drop_question', question_id: 'q_1', at: NOW + 1, base: NOW, sent: true } } }).v.kind, 'ask_held');
  // While a question waits, the "say a line" message was drafted (drafted): the question block stays as is
  assert.equal(view(rec([brief(), accept()], { take: take('working', { words: { about: 'question', text: 'Should the screenshot include the status bar?', question_id: 'q_1' }, drafted: { about: 'giveup', text: 'stop first' } }) })).v.kind, 'ask_held');
  // Before accepting it is the same shape (step=ask_held), only look at words.about (item 1)
  const before = rec([brief()], { take: take('ask_held', { words: { about: 'question', text: 'Include the date?' } }) });
  assert.equal(view(before).v.kind, 'ask_held');
  // Only a mismatch, no question: not treated as a question
  const mm = rec([brief(), accept()], { take: take('working', { mismatches: [{ theirs: 'a', mine: 'b' }] }) });
  assert.notEqual(view(mm).v.kind, 'ask_held');
});
test('the window question has a reply: orange, they replied and waiting for you to let it continue, let Claude keep going', () => {
  const { v, box } = view(rec([brief(), accept()], { take: take('working', { answered: true }) }));
  assert.equal(v.kind, 'work_answered');
  assert.deepEqual(acts(v), [['continue']]);
  assert.equal(box?.urgent, true);
});
test('why it was not delivered directly: password-like, too large, outside the project, a full path written, delivering for me turned off, one line each', () => {
  const r = rec([brief(), accept()], { take: take('wait_deliver', { held: 'looks_like_secret', checks: ITEMS.map((x) => ({ item_id: x.item_id, verdict: 'ok' })) }) });
  const { v } = view(r, { tier: 'receive' });
  assert.equal(v.kind, 'wait_deliver');
  assert.equal(v.block?.alert, true);
  assert.equal(v.block?.title, 'This looks like it contains a password');
  assert.equal(v.ask?.title, 'This may contain a password. Hand it to Li anyway?', 'tapping "Deliver" asks one line first');
  const me = view({ ...r, self: { ...r.self, take: take('wait_deliver', { held: 'person_delivers' }) } }).v;
  assert.equal(me.block?.tail, undefined, 'the "do it myself" tier writes nothing extra');
});
test('started without waiting for my tap and looked outside the project: write which ones, and a count for many; no longer write the blocked-item line', () => {
  const tail = (names: string[]) =>
    view(rec([brief(), accept({ by: 'clone' })], { take: take('wait_deliver', { untapped: true, held: 'looked_outside', held_at: names.map((name) => ({ where: 'outside', name })), checks: ITEMS.map((x) => ({ item_id: x.item_id, verdict: 'ok' })) }) }), { tier: 'receive_work' }).v.block?.tail;
  assert.deepEqual(tail(['~/work/quote.md', '/etc/hosts']), ['It looked at ~/\u2060work/quote.md, /etc/hosts, outside the project. Take a look before delivering.']);
  assert.deepEqual(tail(['~/a', '~/b', '~/c', '~/d']), ['It looked at ~/\u2060a, ~/\u2060b, ~/\u2060c and others (4 in all), outside the project. Take a look before delivering.']);
  // Only one: write it in full. Several: long ones omit the middle levels, the beginning and the file name stay
  const long = '~/Library/Application Support/com.contrarian.couchship/exports/2026-12/weekly-usage-report.md';
  const bare = (names: string[]) => tail(names)![0]!.replace(/\u2060/g, '');
  assert.equal(bare([long]), `It looked at ${long}, outside the project. Take a look before delivering.`);
  assert.equal(bare([long, '/etc/hosts']), 'It looked at ~/Library/Application Support/…/weekly-usage-report.md, /etc/hosts, outside the project. Take a look before delivering.');
  const x = `/Users/Shared/very/deep/folder/${'a'.repeat(60)}-final.docx`;
  assert.equal(bare([x, '/etc/hosts']), `It looked at /Users/Shared/very/…/${'a'.repeat(20)}…a-final.docx, /etc/hosts, outside the project. Take a look before delivering.`);
});
test('some lines handed over were not translated to the other side language: write one line why it stops, the do it myself tier also writes it', () => {
  const all = { held: 'not_their_language', checks: ITEMS.map((x) => ({ item_id: x.item_id, verdict: 'ok' })) };
  for (const tier of ['receive', 'me'] as const) {
    const { v } = view(rec([brief(), accept()], { take: take('wait_deliver', all) }), { tier });
    assert.equal(v.kind, 'wait_deliver');
    assert.equal(v.block?.tail?.length, 1);
    assert.match(v.block!.tail![0], /^Some of it isn’t in the language .+ reads yet\. Take a look before delivering\.$/);
  }
});
test('did not start: a folder not yet trusted says so clearly with no retry; others get retry', () => {
  assert.deepEqual(view(rec([brief(), accept()], { take: take('start_failed', { error: 'not_trusted' }) })).v.trouble, { text: 'This project folder isn’t trusted on your computer yet. Open it there once first', retry: false });
  assert.deepEqual(view(rec([brief(), accept()], { take: take('start_failed', { error: 'spawn: boom' }) })).v.trouble, { text: 'Couldn’t start on your computer. Tap to try again', retry: true });
});
test('did not start: say the reason the computer gave (read-only, system blocked, no response, folder gone), all with retry', () => {
  const said = (error: string) => view(rec([brief(), accept()], { take: take('start_failed', { error }) })).v.trouble;
  assert.deepEqual(said('cant_write'), { text: 'Not started: can’t write in this folder. It may be read-only, or the disk may be full. Fix it on your computer, then tap to try again', retry: true });
  assert.match(said('no_access')!.text, /macOS won’t let OpenPeas open this folder/);
  assert.match(said('no_answer')!.text, /Claude Code didn’t respond/);
  assert.match(said('gone')!.text, /this folder can’t be found on your computer/);
  assert.equal(said('other')!.text, 'Couldn’t start on your computer. Tap to try again');
});
test('the drafted message I sent: becomes waiting for them to reply at once', () => {
  const r = rec([brief()], { take: take('discuss', { mismatches: [{ theirs: 'a', mine: 'b' }], words: { about: 'discuss', text: 'x' } }), tap: { what: 'sent', at: NOW + 1, sent: true } });
  assert.equal(view(r).v.kind, 'discussed');
});
test('tapped deliver and the computer has not replied: write delivered at once, no longer orange', () => {
  const r = rec([brief(), accept()], { take: take('wait_deliver', { checks: ITEMS.map((x) => ({ item_id: x.item_id, verdict: 'ok' })) }), tap: { what: 'deliver', at: NOW + 1, sent: true } });
  const { v, box } = view(r);
  assert.equal(v.kind, 'delivering');
  assert.equal(v.block?.title, 'Delivered to Li. Waiting for Li to review');
  assert.equal(box?.urgent, false);
});
test('stopped waiting for my tap (the daily limit goes through it too): orange, write the computer line as is, one keep going button, calls me', () => {
  const note = 'Done enough for Li today, continue after you tap';
  const { v, box } = view(rec([brief(), accept()], { take: take('paused', { why: 'daily_limit', note }) }));
  assert.equal(v.kind, 'paused');
  assert.equal(v.block?.orange, true);
  assert.deepEqual(v.block?.lines, [note]);
  assert.deepEqual(acts(v), [['continue']]);
  assert.equal(box?.urgent, true);
  assert.ok(needsMe(v));
  // A stop before accepting (read too many times) is the same
  assert.equal(view(rec([brief()], { take: take('paused', { note }) }), { tier: 'receive' }).v.kind, 'paused');
  // Tapped "Keep going": no longer hanging
  assert.notEqual(view(rec([brief(), accept()], { take: take('paused', { note }), tap: { what: 'continue_in_task', at: NOW + 1, base: NOW, sent: true } })).v.kind, 'paused');
});

// ================================================================ the items sent back on 12-11, one each
const OK = ITEMS.map((x) => ({ item_id: x.item_id, verdict: 'ok' }));
const tapOf = (what: string, x: Record<string, unknown> = {}) => ({ what, at: NOW + 1, base: NOW, sent: true, ...x }) as AskSelf['tap'];

test('sent back item 2: tapping Start in X changes the screen at once and hides the buttons; computer asleep writes will start when awake', () => {
  const r = rec([brief()], { take: take('wait_project', { projects: [{ name: 'couchship', device_id: 'pc1' }] }) });
  const { v, box } = view({ ...r, self: { ...r.self, tap: tapOf('start_in', { project: 'couchship' }) } }, { tier: 'receive_work' });
  assert.equal(v.kind, 'starting');
  assert.equal(v.block?.title, 'Starting in couchship. Your clone is opening the task');
  assert.equal(v.pick, undefined);
  assert.deepEqual(v.rows, []);
  assert.equal(box?.urgent, false);
  const asleep = view({ ...r, self: { ...r.self, tap: tapOf('start_in', { project: 'couchship', sent: false }) } }, { pc: 'asleep' }).v;
  assert.equal(asleep.block?.title, 'Computer asleep. Work starts when it wakes');
});
test('sent back item 2: tapping make the clone change it at once becomes your clone is changing, with no Deliver; after needs changes it cannot be delivered either', () => {
  const evs = [brief(), accept(), deliver(), review('reject', [{ item_id: 'it_2', verdict: 'not_done' }], { note: 'needs year-month-day' })];
  const { v } = view(rec(evs, { take: take('wait_rework'), tap: tapOf('rework') }));
  assert.equal(v.kind, 'fixing');
  assert.deepEqual(acts(v), []);
  // Tapped "Needs changes" when done and waiting for me to deliver
  const r = rec([brief(), accept()], { take: take('wait_deliver', { checks: OK }), tap: tapOf('rework', { text: 'make the title shorter' }) });
  const more = view(r).v;
  assert.equal(more.kind, 'more_fixing');
  assert.equal(more.block?.quote, 'make the title shorter');
  assert.ok(!acts(more).flat().includes('deliver'), 'after "Needs changes", "Deliver" can no longer be tapped');
  // The computer says it is changing (no return from the other side): the same
  assert.equal(view(rec([brief(), accept()], { take: take('reworking') })).v.kind, 'more_fixing');
});
test('sent back item 2: after tapping stop changing it no longer says changing; after let Claude keep going it returns to normal working', () => {
  const evs = [brief(), accept(), deliver(), review('reject', [{ item_id: 'it_2', verdict: 'not_done' }])];
  const stopped = view(rec(evs, { take: take('reworking'), tap: tapOf('stop_rework') })).v;
  assert.equal(stopped.kind, 'rejected');
  const cont = view(rec([brief(), accept()], { take: take('working', { answered: true }), tap: tapOf('continue_in_task') })).v;
  assert.equal(cont.kind, 'working');
});
test('sent back item 4: with the computer asleep, tapping Deliver writes computer asleep, will deliver when awake, and the top box too; it does not say delivered', () => {
  const r = rec([brief(), accept()], { take: take('wait_deliver', { checks: OK }), tap: tapOf('deliver', { sent: false }) });
  const { v, box } = view(r, { pc: 'asleep' });
  assert.equal(v.kind, 'deliver_wait');
  assert.equal(v.block?.title, 'Your computer is asleep. It’ll deliver when it wakes');
  assert.equal(box?.line3, 'Your computer is asleep. It’ll deliver when it wakes');
  assert.ok(!/delivered to Li/.test(JSON.stringify(v)));
});
test('sent back item 6: before accepting, opened from ignored, and after declining all have the Full brief row', () => {
  assert.equal(view(rec([brief()])).v.links, 'brief');
  assert.equal(view(rec([brief()], { ignored: true, ignored_at: NOW - 1000 })).v.links, 'brief');
  assert.equal(view(rec([brief(), ev(ME, { type: 'ask.decline', reason: 'no time' })])).v.links, 'brief');
});
test('sent back item 7: the other clone asked and I must answer, the top box turns orange saying N lines asked with go reply, into Needs you', () => {
  const evs = [
    brief(),
    accept(),
    ev(S, { type: 'ask.question', question_id: 'q1', by: 'clone', text: 'Include the date?' }),
    ev(ME, { type: 'ask.escalate', question_id: 'q1', by: 'clone' }),
    ev(S, { type: 'ask.question', question_id: 'q2', by: 'clone', text: 'Where to put it?', to: 'human' }),
  ];
  const { v, box } = view(rec(evs, { take: take('working') }));
  assert.equal(v.decide.length, 2);
  assert.equal(box?.urgent, true);
  assert.equal(box?.line3, 'Li’s clone asked 2 questions');
  assert.equal(box?.button, 'Reply');
  assert.ok(needsMe(v));
});
test('sent back item 8: only give self delivery when there is no computer; a copy the computer prepared never goes the manual way', () => {
  assert.deepEqual(acts(view(rec([brief(), accept()]), { pc: 'none' }).v), [['deliverByHand']]);
  const withPc = view(rec([brief(), accept()], { take: take('working', { delivery: { items: [], delivery_id: 'd1' } }) }), { pc: 'none' }).v;
  assert.ok(!acts(withPc).flat().includes('deliverByHand'));
  assert.ok(!acts(view(rec([brief(), accept()]), { pc: 'asleep' }).v).flat().includes('deliverByHand'), 'computer asleep does not count as no computer');
});
test('sent back item 9: an accept I tapped myself does not write without your tap; only an accept done by the clone does', () => {
  assert.equal(view(rec([brief(), accept()], { take: take('working') }), { tier: 'receive_work' }).v.kind, 'working');
  assert.equal(view(rec([brief(), accept({ by: 'clone' })], { take: take('working') }), { tier: 'receive_work' }).v.kind, 'untapped');
});
test('sent back item 9: the clone is still matching and not matched, do not write checked, this is the matched version', () => {
  const r = rec([brief(), ev(ME, { type: 'ask.ack', by: 'clone' })], { take: take('reading') });
  assert.notEqual(view(r, { tier: 'receive' }).v.kind, 'new_clone');
  const noTalk = rec([brief()], { take: take('wait_accept') });
  assert.equal(view(noTalk, { tier: 'receive' }).v.kind, 'new', 'the clones never matched a single line');
});
test('sent back item 9: cancelled before accepting, do not write task stopped', () => {
  const v = view(rec([brief(), ev(S, { type: 'ask.cancel' })])).v;
  assert.equal(v.kind, 'cancelled');
  assert.deepEqual(v.block?.lines, ['Work hadn’t started, so there’s nothing to do.']);
  assert.equal(v.links, 'brief');
});
test('sent back item 9: where the project is chosen write the computer name, not its id; after accepting there is no do not start leave it for now', () => {
  const r = rec([brief(), accept()], { take: take('wait_project', { projects: [{ name: 'couchship', device_id: 'dev_9f3c' }, { name: 'web', device_id: 'dev_x' }] }) });
  const v = view(r, { pcNames: { dev_9f3c: 'Office Mac' } }).v;
  assert.equal(v.kind, 'where');
  assert.deepEqual(v.pick?.options, [{ name: 'couchship', device: 'Office Mac' }, { name: 'web' }]);
  assert.equal(v.pick?.putOff, false);
  assert.ok(!JSON.stringify(v).includes('dev_9f3c'));
  assert.equal(view(rec([brief()], { take: take('wait_project', { projects: [{ name: 'couchship', device_id: 'x' }] }) })).v.pick?.putOff, true);
});
test('sent back item 11: before delivering show the overall note and what the clone decided; a blocked one says which item and which file, never the password text', () => {
  const delivery = { items: [], delivery_id: 'd1', summary: 'export fixed', decisions: [{ text: 'Use year-month-day dates', chose: '2026-12-11' }, { bad: 1 }] };
  const r = rec([brief(), accept()], { take: take('wait_deliver', { delivery, checks: OK, held: 'looks_like_secret', held_at: [{ where: 'item', item_id: 'it_2' }, { where: 'file', name: 'config.env' }] }) });
  const { v } = view(r, { tier: 'receive' });
  assert.equal(v.block?.did, 'export fixed');
  assert.deepEqual(v.sending, { decisions: [{ text: 'Use year-month-day dates', chose: '2026-12-11' }] });
  assert.equal(v.block?.title, 'This looks like it contains a password');
  assert.match(v.block!.lines[0], /^Held back: “.+”, file config\.env$/);
});
test('item 5: when the computer did not do it, write the line it gave; if an update is needed write it only works after updating', () => {
  const r = rec([brief()], { take_err: { outcome: 'refused', text: 'Li just changed the request, take another look', at: NOW } });
  assert.equal(view(r).v.trouble?.text, 'Li just changed the request, take another look');
  assert.equal(view(rec([brief()], { take_err: { outcome: 'unsupported', at: NOW } })).v.trouble?.text, 'Update OpenPeas on your computer first');
  assert.equal(view(rec([brief()], { take_err: { outcome: 'failed', at: NOW } })).v.trouble?.text, 'Your computer couldn’t do it. Tap again');
});
test('drafted message: after saying it, going back to the discuss screen keeps the discuss message; it spins only after I tap change it', () => {
  const r = rec([brief()], { take: take('discuss', { mismatches: [{ theirs: 'a', mine: 'b' }], words: { about: 'decline', text: 'sorry' } }), take_words: { discuss: 'ask first', decline: 'sorry' } });
  const v = view(r).v;
  assert.equal(v.kind, 'differ');
  assert.equal(v.words?.text, 'ask first');
  assert.equal(v.words?.busy, false);
  const busy = view({ ...r, self: { ...r.self, tap: tapOf('words', { about: 'discuss', text: 'shorter' }) } }).v;
  assert.equal(busy.words?.busy, true);
});
test('no computer: after ignoring, when they speak in the chat again it comes back by itself', () => {
  const r = rec([brief()], { ignored: true, ignored_at: NOW - 60_000 });
  assert.equal(isIgnored(r), true);
  assert.equal(isIgnored(r, NOW - 120_000), true, 'what was said before ignoring does not count');
  assert.equal(isIgnored(r, NOW - 1_000), false);
  assert.notEqual(view(r, { heardAt: NOW - 1_000 }).v.kind, 'ignored_open');
});

// ================================================================ review on the 12-11 evening: the 5 remaining spots and the ones changed together
test('review item 2: after accepting, the computer asks where to start, and tapping Start in X changes the screen at once', () => {
  const r = rec([brief(), accept()], { take: take('wait_project', { projects: [{ name: 'couchship', device_id: 'pc1' }] }), tap: tapOf('start_in', { project: 'couchship' }) });
  assert.equal(view(r).v.kind, 'starting');
});
test('review item 3: with no computer, sent back or asked to check also gives Deliver to them', () => {
  const back = [brief(), accept(), deliver(), review('reject', [{ item_id: 'it_2', verdict: 'not_done' }])];
  assert.deepEqual(acts(view(rec(back), { pc: 'none' }).v), [['deliverByHand']]);
  const check = [brief(), accept(), deliver(), review('needs_evidence', [{ item_id: 'it_1', verdict: 'need_proof' }])];
  assert.deepEqual(acts(view(rec(check), { pc: 'none' }).v), [['deliverByHand']]);
  assert.deepEqual(acts(view(rec(back), { pc: 'awake' }).v), [['goFix']], 'with a computer, still let the clone go and change it');
});
test('review item 4: computer awake with no reply for 2 minutes, the button is put back and writes the computer has not replied, tap again', () => {
  const r = rec([brief(), accept()], { take: take('wait_deliver', { checks: OK }), tap: { what: 'deliver', at: NOW - 130_000, base: 0, sent: true } });
  const { v } = view(r);
  assert.equal(v.kind, 'wait_deliver');
  assert.deepEqual(acts(v), [['deliver'], ['more']]);
  assert.equal(v.trouble?.text, 'No reply from your computer yet. Tap again');
  assert.equal(view(rec([brief(), accept()], { take: take('wait_deliver', { checks: OK }), tap: { what: 'deliver', at: NOW - 60_000, base: 0, sent: true } })).v.kind, 'delivering');
});
test('together: the account has a computer but this phone never connected, do not write computer asleep, write this phone is not yet connected to your computer, with Go connect', () => {
  const v = view(rec([brief(), accept()]), { pc: 'unpaired' }).v;
  assert.equal(v.block?.title, 'This phone isn’t connected to your computer yet');
  assert.ok(!JSON.stringify(v).includes('asleep'));
  assert.equal(v.trouble?.link, true);
  const r = rec([brief(), accept(), ev(ME, { type: 'ask.progress', item_states: { it_1: 'done' } })], { take: take('working') });
  assert.equal(view(r, { pc: 'unpaired' }).v.block?.title, 'Your clone is on it');
});
test('together: when something is still unclear, do not write checked, below is the matched version', () => {
  const r = rec([brief(), ev(ME, { type: 'ask.ack', by: 'clone' })], { take: take('wait_accept', { mismatches: [{ theirs: 'a', mine: 'b' }] }) });
  assert.equal(view(r, { tier: 'receive' }).v.kind, 'new');
});
test('together: the stop screen before accepting can also decline', () => {
  assert.deepEqual(acts(view(rec([brief()], { take: take('paused', { note: 'x' }) })).v), [['continue'], ['decline']]);
  assert.deepEqual(acts(view(rec([brief(), accept()], { take: take('paused', { note: 'x' }) })).v), [['continue']]);
});
test('together: the item changed and was not sent, write they just changed the request, take another look', () => {
  assert.equal(view(rec([brief(), accept()], { take: take('working'), take_err: { outcome: 'changed', kept: 'shorter', at: NOW } })).v.trouble?.text, 'Li just changed the brief. Take another look');
});
test('together: the computer did not bring an item-by-item comparison, do not write your clone checked', () => {
  const v = view(rec([brief(), accept()], { take: take('wait_deliver') })).v;
  assert.equal(v.kind, 'wait_deliver');
  assert.ok(!v.block!.lines.join('').includes('checked'));
  assert.ok(view(rec([brief(), accept()], { take: take('wait_deliver', { checks: OK }) })).v.block!.lines[0].includes('Your clone checked'));
});
test('together: after sending and then tapping say a line, it is still waiting for them to reply', () => {
  const r = rec([brief()], { take: take('discuss', { words: { about: 'decline', text: 'x' } }), said_base: NOW, tap: tapOf('words', { about: 'decline' }) });
  assert.equal(view(r).v.kind, 'discussed');
});
test('items 11 and 12: same-name projects write the folder on both rows; the line carried while waiting for me is written as is; an old version and a non-contact one each get a line', () => {
  const r = rec([brief(), accept()], { take: take('wait_project', { note: 'both are called app', projects: [{ name: 'app', device_id: 'd', id: 'p1', folder: 'work' }, { name: 'app', device_id: 'd', id: 'p2', folder: 'home' }] }) });
  const v = view(r).v;
  assert.deepEqual(v.pick?.options, [{ name: 'app', folder: 'work', id: 'p1' }, { name: 'app', folder: 'home', id: 'p2' }]);
  assert.ok(v.block?.lines.includes('both are called app'));
  const old = view(rec([brief(), accept()], { take: take('wait_deliver', { checks: OK, held: 'old_version' }) }), { tier: 'receive' }).v;
  assert.deepEqual(old.block?.tail, ['Li changed the brief, and this was made for the earlier version. Take a look before delivering.']);
  const nc = view(rec([brief(), accept()], { take: take('wait_deliver', { checks: OK, held: 'not_contact' }) }), { tier: 'receive' }).v;
  assert.deepEqual(nc.block?.tail, ['Li is no longer one of your contacts. Take a look before delivering.']);
});
test('item 14: I have the clone draft something else and the question is still there', () => {
  const r = rec([brief(), accept()], { take: take('working', { words: { about: 'cannot', text: 'cannot do it' } }), take_q: { text: 'Include the date?', question_id: 'q1', at: NOW } });
  const v = view(r).v;
  assert.equal(v.kind, 'ask_held');
  assert.equal(v.words?.text, 'Include the date?');
});

test('after redelivery: the line under the changed item saying changed this time is still there and other items have none; one that asked me to check and redeliver keeps it too; the first delivery has none', () => {
  const back = [brief(), accept(), deliver(), review('reject', [{ item_id: 'it_2', verdict: 'not_done' }, { item_id: 'it_1', verdict: 'ok' }], { note: 'needs year-month-day' })];
  const again = deliver({ items: ITEMS.map((x) => ({ item_id: x.item_id, result: 'done', where: x.item_id === 'it_2' ? 'file name changed to year-month-day' : 'w', how_verified: 'h' })) });
  const { v } = view(rec([...back, again]));
  assert.equal(v.kind, 'resent');
  assert.deepEqual(v.list.items.map((x) => x.note), [{ text: 'Changed this time: file name changed to year-month-day', orange: false }, undefined, undefined]);
  const ask = view(rec([brief(), accept(), deliver(), review('needs_evidence', [{ item_id: 'it_1', verdict: 'need_proof' }]), deliver({ items: ITEMS.map((x) => ({ item_id: x.item_id, result: 'done', where: 'added the iPad screenshot', how_verified: 'h' })) })])).v;
  assert.deepEqual(ask.list.items.map((x) => x.note?.text), ['added the iPad screenshot', undefined, undefined]);
  assert.deepEqual(view(rec([brief(), accept(), deliver()])).v.list.items.map((x) => x.note), [undefined, undefined, undefined]);
});

test('the taking page also writes what time it started and delivered, never how long it waited; not started or finished ones do not', () => {
  const t = (h: number, m: number) => new Date(2026, 11, 11, h, m).getTime();
  const b = { ...brief(), server_ms: t(9, 0) };
  const a = { ...accept(), server_ms: t(10, 14) };
  const d = { ...deliver(), server_ms: t(13, 5) };
  assert.equal(view(rec([b, a])).v.since, 'Started: Today 10:14');
  assert.equal(view(rec([b, a, d])).v.since, 'Delivered: Today 13:05');
  assert.equal(view(rec([b])).v.since, undefined);
  assert.equal(view(rec([b, a, { ...review('accept'), server_ms: t(14, 0) }])).v.since, 'Started: Today 10:14', 'an acceptance without delivery does not count, still working');
  assert.equal(view(rec([b, a, d, { ...review('accept'), server_ms: t(14, 0) }])).v.since, undefined);
  for (const v of [view(rec([b, a])).v, view(rec([b, a, d])).v]) assert.ok(!/waited|hours? ago|minutes? ago/.test(JSON.stringify(v)));
  const src = readFileSync(join(import.meta.dirname, 'incomingScreen.tsx'), 'utf8');
  assert.match(src, /v\.since \? <Gray/, 'this page really renders');
});

// ================================================================ an item from a person on the web (web-clone-chat spec section 9: no delivery or review on the web)
test('an item from a person on the web: do not write handed to them waiting for their review, I have to go tell them; other tiers also wait for my tap', () => {
  const web = (events: AskEvent[], self: AskSelf = {}): AskRec => ({ ...rec(events, self), peer: 'web:thr_1' });
  const said = (r: AskRec, tier: Tier = 'receive', pc: PcState = 'awake') => {
    const { v, box } = view(r, { tier, pc });
    return { v, box, all: JSON.stringify([v.block, v.rows, v.trouble, box]) };
  };
  // Done: even if the computer did not say blocked it waits for me, the button is "go tell them"
  const ready = said(web([brief(), accept()], { take: take('wait_deliver', { checks: OK }) }));
  assert.equal(ready.v.kind, 'wait_deliver');
  assert.equal(ready.v.block?.title, 'Done. Let Li know');
  assert.deepEqual(ready.v.rows.map((x) => x.map((b) => b.label)), [['Tell Li'], ['More changes']]);
  // Just tapped, computer asleep, already delivered: all the same screen, the top box closes
  const tap = { what: 'deliver', at: NOW, base: 0, sent: true } as const;
  for (const r of [said(web([brief(), accept()], { take: take('wait_deliver', { checks: OK }), tap })), said(web([brief(), accept()], { take: take('wait_deliver', { checks: OK }), tap }), 'receive', 'asleep'), said(web([brief(), accept(), deliver()]))]) {
    assert.equal(r.v.kind, 'web_done');
    assert.deepEqual(acts(r.v), [['tellWeb']]);
    assert.equal(r.box, null);
  }
  // No computer, in progress
  const none = said(web([brief(), accept()]), 'me', 'none');
  const fixing = said(web([brief(), accept()], { take: take('reworking') }), 'me');
  for (const x of [ready, none, fixing, said(web([brief(), accept(), deliver()]))]) assert.doesNotMatch(x.all.replace(/"act":"\w+"/g, ''), /hand(ed)? (it )?(over|to)|deliver|review/i); // act names are internal, only the shown words matter
});
