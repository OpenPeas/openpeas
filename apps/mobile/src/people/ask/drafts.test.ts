// How an entrust draft proceeds: ask -> answer -> write -> look once; edit and "stop editing"; fix mismatches with my words on the spot; change person; change requirements.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { answerDraft, applyFix, askIdOf, diffBrief, draftTitle, fixOf, leftOf, newDraft, nothingToSend, onDraftMsg, readBrief, readTrouble, rebase, reviseDraft, skipDraft, swapBrief, troubleOn, undoPayload, undoRevise } from './drafts.ts';
import { foldAsk } from './fold.ts';
import type { Brief, Draft } from './types.ts';

const sample = JSON.parse(readFileSync(new URL('../../../../../docs/protocol/samples/people/self.ask.draft.json', import.meta.url), 'utf8'));
const start = () => newDraft({ draft_id: sample.draft_id, to: sample.to, said: ' Lee, the export button is gone on iPad ', project: 'p_1', project_name: 'CouchShip', now: 1 });
const msg = (x: object) => ({ type: 'self.ask.draft', schema: 1, draft_id: sample.draft_id, to: sample.to, ...x });
const Q = [{ question_id: 'q_1', text: 'Where does the date go?', options: [{ label: 'Before the file name', description: 'Sorts nicely' }, 'After the file name'] }, { question_id: 'q_2', text: 'Which pages?', options: ['Home', 'Task page'], multi: true }];
const ready = (): Draft => onDraftMsg({ ...start(), turn: 2, stage: 'writing' }, msg({ ...sample, mismatches: [], stage: 'ready', turn: 2 }), { now: 9 })!;

test('ask -> answer -> write -> written: what each step changes into; an old round does not overwrite a new one', () => {
  let d = start();
  assert.equal(d.said, 'Lee, the export button is gone on iPad');
  d = onDraftMsg(d, msg({ stage: 'asking', turn: 1, brief: { title: 'Export button on iPad' }, questions: Q, split: 3 }), { now: 2 })!;
  assert.equal(d.stage, 'asking');
  assert.equal(draftTitle(d), 'Export button on iPad', 'even before it is written there is an item name made by the clone');
  assert.deepEqual(d.questions[0].options, [{ label: 'Before the file name', description: 'Sorts nicely' }, { label: 'After the file name' }]);
  assert.equal(d.questions[1].multi, true);
  assert.equal(d.split, 3);
  d = answerDraft(d, [{ question_id: 'q_1', picks: ['Before the file name'] }, { question_id: 'q_2', picks: [], text: 'Both' }], 3);
  assert.deepEqual([d.stage, d.turn, d.answered], ['writing', 2, 2]);
  assert.equal(onDraftMsg(d, msg({ stage: 'asking', turn: 1, questions: Q }), { now: 4 }), d, 'a late message from the previous round does not take the user back');
  d = onDraftMsg(d, msg({ ...sample, stage: 'ready', turn: 2 }), { now: 5 })!;
  assert.equal(d.stage, 'ready');
  assert.equal(d.brief?.items.length, 3);
  assert.equal(d.mismatches.length, sample.mismatches.length);
  assert.equal(d.changes, undefined, 'the first time it is written does not count as edited');
});

test('protocol samples (without stage, turn) still count as written; a draft never seen on my other phone can still be built; one missing the checklist does not count as written', () => {
  const d = onDraftMsg(undefined, sample, { from_device: 'd_mac', now: 5 })!;
  assert.deepEqual([d.stage, d.pc, d.to], ['ready', 'd_mac', sample.to]);
  assert.equal(d.said, sample.brief.origin_said);
  const s = start();
  assert.equal(onDraftMsg(s, msg({ stage: 'ready', brief: { title: 'Name only' } }), { now: 2 }), s);
  assert.equal(readBrief({ title: 'x', items: [] }), undefined);
  assert.deepEqual(readBrief({ title: 'x', items: [{ item_id: 'it_1', text: 'a' }], fixed: 'bad', why: 3 }), { title: 'x', one_line: 'x', want: 'x', items: [{ item_id: 'it_1', text: 'a', level: 'must' }] });
  assert.equal(onDraftMsg(start(), msg({ stage: 'asking', questions: [] }), { now: 2 })!.stage, 'looking', 'no questions given: do not let anyone tap into an empty card');
  assert.equal(onDraftMsg({ ...s, stage: 'sent' }, msg({ ...sample, stage: 'ready' }), { now: 3 })!.stage, 'sent', 'once sent, no longer touched');
});

test('a draft the computer created, first seen on this device: use the round it brings, 0 if none, so later ones are not taken as old and dropped', () => {
  const a = onDraftMsg(undefined, msg({ stage: 'writing' }), { now: 1 })!;
  assert.deepEqual([a.stage, a.turn], ['writing', 0]);
  assert.equal(onDraftMsg(a, msg({ ...sample, stage: 'ready', turn: 0 }), { now: 2 })!.stage, 'ready');
  assert.equal(onDraftMsg(undefined, msg({ stage: 'writing', turn: 3 }), { now: 1 })!.turn, 3);
});

test('one with revise_of is a change of requirements: recognised whether created by the computer or by another phone; remembered even if later messages omit it', () => {
  const a = onDraftMsg(undefined, msg({ stage: 'revising', turn: 2, revise_of: { ask_id: 'ask_9', version: 3 } }), { now: 1 })!;
  assert.deepEqual(a.revise_of, { ask_id: 'ask_9', version: 3 });
  assert.deepEqual(onDraftMsg(a, msg({ ...sample, stage: 'ready', turn: 2 }), { now: 2 })!.revise_of, { ask_id: 'ask_9', version: 3 });
});

test('the id of an item is computed from the draft id: the same draft gives the same id wherever it is computed, different drafts differ', () => {
  assert.equal(askIdOf('dr_1'), askIdOf('dr_1'));
  assert.notEqual(askIdOf('dr_1'), askIdOf('dr_2'));
  assert.match(askIdOf('dr_1'), /^ask_[0-9a-f]{24}$/);
});

test('still mismatched after an edit: unhandled ones stay flagged; handled ones do not come back, flagged again only if the text of that item changed again', () => {
  const inv = (item_id: string) => ({ item_id, text: 'You never said this; the clone added it', kind: 'invented' });
  const d0 = { ...ready(), mismatches: [inv('it_1'), inv('it_2'), { item_id: 'it_3', text: 'You said preferably; this says must', kind: 'made_required' }] } as Draft;
  const d1 = reviseDraft(applyFix(applyFix(d0, 1, 1), 2, 2), 'Write the effort as one day', 3);
  const back = { ...d1.brief!, estimate: 'One day' };
  // The computer did not re-check this time: ones unhandled last round are still there, handled ones are not
  const a = onDraftMsg(d1, msg({ stage: 'ready', turn: d1.turn, brief: back }), { now: 4 })!;
  assert.deepEqual([a.mismatches.map((m) => m.item_id), a.fixed, leftOf(a)], [['it_1'], [], 1]);
  // Re-checked and reported again, a different wording is also recognised: handled ones still don't come back
  const b = onDraftMsg(d1, msg({ stage: 'ready', turn: d1.turn, brief: back, mismatches: [inv('it_1'), inv('it_2'), { item_id: 'it_3', text: 'You said preferably for this one', kind: 'made_required' }] }), { now: 4 })!;
  assert.deepEqual(b.mismatches.map((m) => m.item_id), ['it_1']);
  // That item's text changed again this time: flag it again
  const items = back.items.map((i) => (i.item_id === 'it_3' ? { ...i, text: 'Reworded' } : i));
  const c = onDraftMsg(d1, msg({ stage: 'ready', turn: d1.turn, brief: { ...back, items }, mismatches: [{ item_id: 'it_3', text: 'x', kind: 'made_required' }] }), { now: 4 })!;
  assert.equal(c.mismatches.length, 1);
});

test('a new version came out while I was editing: apply only my changed places, leave of other people alone; if the same item was changed by both, I must look again; if after editing it equals the current one there is nothing to send', () => {
  const ev = (from: string, ms: number, body: object, id: string) => ({ msg_id: id, server_ms: ms, from_account: from, body: { ask_id: 'a', by: 'human', role: from === 'me' ? 'sender' : 'taker', ...body } });
  const I = (item_id: string, text: string) => ({ item_id, text, level: 'must' });
  const v1 = [I('it_1', 'A'), I('it_2', 'B'), I('it_3', 'C')];
  const brief: Brief = { title: 't', one_line: 'o', want: 'w', estimate: 'Half a day', items: v1 };
  const fold = (from: string, items: object[], changes: object[], extra = {}) => foldAsk([ev('me', 1, { type: 'ask.brief', ...brief }, 'm1'), ev(from, 2, { type: 'ask.revise', items, changes, ...extra }, 'm2')] as never, { sender: 'me', taker: 'li' });
  const d = (b: Partial<Brief>, version = 1) => ({ to: 'li', brief: { ...brief, ...b }, revise_of: { ask_id: 'a', version } });
  // He changed item 2 and added one; I change item 1, delete item 3, change the estimate, and also add one (ids collided)
  const f = fold('li', [I('it_1', 'A'), I('it_2', 'B2'), I('it_3', 'C'), I('it_4', 'Added by him')], [{ item_id: 'it_2', from: 'B', to: 'B2' }, { item_id: 'it_4', from: null, to: 'Added by him' }]);
  const x = rebase(f, d({ estimate: 'One day', items: [I('it_1', 'A2'), I('it_2', 'B'), I('it_4', 'Added by me')] }));
  assert.deepEqual(x.brief.items.map((i) => [i.item_id, i.text]), [['it_1', 'A2'], ['it_2', 'B2'], ['it_4', 'Added by him'], ['it_5', 'Added by me']]);
  assert.deepEqual([x.brief.estimate, x.clash, x.moved], ['One day', [], true]);
  // The same item: mine goes in first, and what he changed it to is spelled out
  const y = rebase(f, d({ items: [I('it_1', 'A'), I('it_2', 'B3'), I('it_3', 'C')] }));
  assert.deepEqual([y.clash, y.brief.items[1].text], [[{ item_id: 'it_2', now: 'B2' }], 'B3']);
  const gone = fold('me', [I('it_1', 'A'), I('it_3', 'C')], [{ item_id: 'it_2', from: 'B', to: null }]);
  assert.deepEqual(rebase(gone, d({ items: [I('it_1', 'A'), I('it_2', 'B3'), I('it_3', 'C')] })).clash, [{ item_id: 'it_2', now: null, by_me: true }]);
  // Changed into the same thing: not a clash, and nothing to send
  const same = d({ items: [I('it_1', 'A'), I('it_2', 'B2'), I('it_3', 'C')] });
  assert.deepEqual([rebase(f, same).clash, nothingToSend(f, same)], [[], true]);
  assert.equal(nothingToSend(f, d({})), true, 'nothing changed');
  assert.equal(nothingToSend(f, d({ estimate: 'Two days' })), false);
});

test('result from the computer: done has no status; an unrecognised one counts as not done and carries the original text; "N still unanswered" goes back to those questions', () => {
  assert.equal(readTrouble({ outcome: 'done' }, 1), null);
  assert.deepEqual(readTrouble({ outcome: 'x_new', card_text: 'Original words' }, 1), { outcome: 'failed', at: 1, card_text: 'Original words' });
  const asked = onDraftMsg(start(), msg({ stage: 'asking', turn: 1, questions: Q }), { now: 2 })!;
  const no = troubleOn(answerDraft(asked, [], 3), { outcome: 'refused', at: 4, card_text: '1 still unanswered' });
  assert.deepEqual([no.stage, no.trouble?.card_text], ['asking', '1 still unanswered']);
});

test('stop answering and write straight away; a backend problem stays at the earlier step', () => {
  const d = skipDraft({ ...start(), stage: 'asking' }, 2);
  assert.deepEqual([d.stage, d.skipped, d.answered], ['writing', true, 0]);
  assert.equal(troubleOn(d, { outcome: 'quota', at: 3 }).trouble?.outcome, 'quota');
  assert.equal(troubleOn(ready(), { outcome: 'failed', at: 3 }).trouble, undefined, 'a written draft is not affected');
});

test('edit: do not touch the original while editing; once edited mark which places changed this round; stop editing goes back to before the edit; if unsure, ask first and carry on editing after the answer', () => {
  const d0 = ready();
  const d1 = reviseDraft(d0, 'Keep the old ones 7 days', 10);
  assert.equal(d1.stage, 'revising');
  assert.deepEqual(d1.brief, d0.brief);
  const back = undoRevise(d1, 11);
  assert.deepEqual([back.stage, back.edit, back.changes], ['ready', undefined, undefined]);
  assert.deepEqual(back.brief, d0.brief);
  const next = { ...sample.brief, items: sample.brief.items.map((i: any) => (i.item_id === 'it_3' ? { ...i, text: 'Keep old data 7 days' } : i)), estimate: 'One day' };
  const asked = onDraftMsg(d1, msg({ stage: 'asking', turn: d1.turn, questions: [Q[0]] }), { now: 12 })!;
  assert.equal(asked.stage, 'asking');
  assert.equal(answerDraft(asked, [{ question_id: 'q_1', picks: ['x'] }], 13).stage, 'revising', 'after answering carry on editing, not rewriting');
  const d2 = onDraftMsg(d1, msg({ stage: 'ready', turn: d1.turn, brief: next }), { now: 14 })!;
  assert.deepEqual(d2.changes, [{ item_id: 'it_3', from: 'Keep old data for 30 days', to: 'Keep old data 7 days' }, { field: 'estimate', from: null, to: 'One day' }]);
  // Edit another round: only the latest round is marked
  const d3 = onDraftMsg(reviseDraft(d2, 'Write the effort as two days', 15), msg({ stage: 'ready', brief: { ...next, estimate: 'Two days' } }), { now: 16 })!;
  assert.deepEqual(d3.changes, [{ field: 'estimate', from: 'One day', to: 'Two days' }]);
});

test('mismatches with my original words: one written as a different number is switched back to what I said, an extra one removed, a suggestion written as required changed back to preferred, an omitted one added; each counts as one place, grey once tapped', () => {
  // The first mismatch comes from the protocol sample; fixOf takes the quoted text between 「」.
  const d = { ...ready(), mismatches: [sample.mismatches[0], { item_id: 'it_2', text: 'You never said this; your clone added it', kind: 'invented' }, { item_id: 'it_1', text: 'You said nice to have; it was written as required', kind: 'made_required' }, { text: 'You said 「Do not touch iPhone」, and that is missing here', kind: 'missing_limit' }, { text: 'Something is missing', kind: 'missing_limit' }] } as Draft;
  assert.deepEqual(d.mismatches.map((m) => fixOf(d, m)?.op ?? null), ['text', 'drop', 'nice', 'add', null]);
  let x = applyFix(d, 0, 1);
  assert.equal(x.brief!.items[2].text, 'Keep old data for a month');
  x = applyFix(applyFix(applyFix(x, 1, 2), 2, 3), 3, 4);
  assert.deepEqual(x.brief!.items.map((i) => [i.item_id, i.text, i.level]), [['it_1', 'The export button is visible in iPad two-column view too', 'nice'], ['it_3', 'Keep old data for a month', 'nice'], ['it_4', 'Do not touch iPhone', 'must']]);
  assert.deepEqual(x.fixed, [0, 1, 2, 3]);
  assert.equal(applyFix(x, 1, 5), x, 'a second tap changes nothing');
  const one = { ...d, brief: { ...d.brief!, items: [d.brief!.items[1]] } };
  assert.equal(applyFix(one, 1, 1), one, 'not removed when only one item is left');
});

test('change person: where the original person is mentioned it becomes the new person; if my original words name him, they are not carried over', () => {
  const b: Brief = { title: 'Export button', one_line: 'Ask Ann to fix it', want: 'Ann moves the button to the top right', careful: 'Leave the layout Ann changed last time alone', items: [{ item_id: 'it_1', text: 'Ann has looked at it on iPad' }], origin_said: 'Ann, the button is gone, fix it' };
  const s = swapBrief(b, ['Ann', 'Ann (design)', ''], 'Bob');
  assert.ok(!JSON.stringify(s).includes('Ann'));
  assert.equal(s.careful, 'Leave the layout Bob changed last time alone');
  assert.equal(s.origin_said, 'Bob moves the button to the top right');
  assert.equal(swapBrief({ ...b, origin_said: 'the button is gone' }, ['Ann'], 'Bob').origin_said, 'the button is gone');
  assert.deepEqual(diffBrief(b, b), []);
});

test('wrong, change it back: the checklist and the changed fields revert to before that version; version 1 cannot be taken back', () => {
  const ev = (id: string, ms: number, body: object) => ({ msg_id: id, server_ms: ms, from_account: 'me', body: { by: 'human', role: 'sender', ask_id: 'ask_1', ...body } });
  const f = foldAsk(
    [ev('m1', 1, { type: 'ask.brief', title: 'T', want: 'w', items: [{ item_id: 'it_1', text: 'Keep 30 days' }] }), ev('m2', 2, { type: 'ask.revise', seen_event_id: 'm1', items: [{ item_id: 'it_1', text: 'Keep 7 days' }], why: 'Saves space' })],
    { sender: 'me', taker: 'li' },
  );
  assert.deepEqual(undoPayload(f, 'm2'), { items: [{ item_id: 'it_1', text: 'Keep 30 days' }], changes: [{ item_id: 'it_1', from: 'Keep 7 days', to: 'Keep 30 days' }], fields: { why: null }, undo_of: 'm2' });
  assert.equal(undoPayload(f, 'm1'), null);
});
