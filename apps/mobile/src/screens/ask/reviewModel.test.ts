// What the review page shows and what a tap sends (screen spec ask-review). Made-up data, not a real ledger.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { acceptOut, allPicked, checkFresh, decisionsOf, differsOf, evidenceLabel, evidenceOut, partialOut, partSplit, pickAllFirst, picksFor, withPicks, rejectDefault, rejectOut, rejectSource, reviewView, sayLine, summary, takeAsk, theirLang, toldFixed, toldNote } from './reviewModel.ts';
import { accept, brief, deliver, ITEMS, ME, rec, review, tr } from './reviewSample.ts';

/** Real language files: the UI language is ui, and if lng is given it follows lng */
const word = (ui: string) => (k: string, o: Record<string, unknown> = {}): string => {
  const all = JSON.parse(readFileSync(join(import.meta.dirname, `../../i18n/locales/${String(o.lng ?? ui)}.json`), 'utf8'));
  const x = k.split('.').reduce((a: any, p) => a?.[p], all);
  assert.equal(typeof x, 'string', k);
  return String(x).replace(/\{\{(\w+)\}\}/g, (_, n) => String(o[n]));
};
const name = 'Zhou';
const view = (r: Parameters<typeof reviewView>[0], o: Partial<Parameters<typeof reviewView>[1]> = {}) => reviewView(r, { name, pcOnline: true, tr, ...o });
const check = (at: number, items: { item_id: string; verdict: string; note?: string; rounds?: number }[], extra = {}) => ({ check: { items, at, ...extra } });

test('delivered, my clone has not finished checking: white bar "still checking", grey numbers, no unusable buttons', () => {
  const r = rec([brief(), accept(), deliver()]);
  const v = view(r);
  assert.equal(v.phase, 'checking');
  assert.equal(v.banner.tone, 'white');
  assert.equal(v.banner.spin, true);
  assert.match(v.banner.lines[0], /checkingNote/);
  assert.ok(v.lines.every((l) => l.mark === 'num'));
  assert.equal(v.bottom, 'none');
  assert.equal(v.locked, true);
  assert.doesNotMatch(v.right, /doneOf/, 'not written as "done 0/3" when unchecked');
});

test('computer asleep: says "your computer is off", the person reviews by hand', () => {
  const v = view(rec([brief(), accept(), deliver()]), { pcOnline: false });
  assert.equal(v.phase, 'asleep');
  assert.match(v.banner.head, /ask\.review\.asleep/);
});

test('an old check does not count: it checked the previous delivery, wait for the new one', () => {
  const evs = [brief(), accept(), deliver()];
  const r = rec(evs, check(2500, [{ item_id: 'it_1', verdict: 'ok' }]));
  assert.equal(checkFresh(r), false);
  const r2 = rec(evs, check(1, [{ item_id: 'it_1', verdict: 'ok' }], { delivery_event_id: r.f.deliver!.event_id }));
  assert.equal(checkFresh(r2), true);
});

test('checked: orange bar, one summary line, each item green check / orange question mark / empty circle, problems first, progress ring 1/3', () => {
  const r = rec([brief(), accept(), deliver()], check(4000, [
    { item_id: 'it_1', verdict: 'ok' },
    { item_id: 'it_2', verdict: 'missing', note: 'file name has no date' },
    { item_id: 'it_3', verdict: 'doubt', note: 'did not say how it was verified' },
  ]));
  const v = view(r);
  assert.equal(v.phase, 'wait');
  assert.equal(v.banner.tone, 'orange');
  assert.deepEqual(v.lines.map((l) => l.mark), ['missing', 'doubt', 'ok']);
  assert.match(v.lines[0].note!, /missingNote/);
  assert.match(v.lines[1].note!, /doubtNote/);
  assert.equal(v.lines[1].nice, true);
  assert.deepEqual(v.banner.progress, { done: 1, total: 3 });
  assert.equal(v.bottom, 'four');
  assert.equal(v.canEvidence, true);
  assert.equal(v.canPartial, true);
});

test('all done: only two buttons left (accept, send back)', () => {
  const r = rec([brief(), accept(), deliver()], check(4000, ['it_1', 'it_2', 'it_3'].map((item_id) => ({ item_id, verdict: 'ok' }))));
  const v = view(r);
  assert.equal(v.bottom, 'two');
  assert.match(v.banner.lines[0], /allOk/);
});

test('accept: no question if all done; ask once more if some are not done, unknown, or the clone has not checked', () => {
  const en = word('en') as never;
  assert.equal(takeAsk({ missing: 0, doubt: 0, manual: false }, en), null);
  assert.equal(takeAsk({ missing: 1, doubt: 0, manual: false }, en)!.title, '1 not done. Accept everything anyway?');
  assert.equal(takeAsk({ missing: 1, doubt: 2, manual: false }, en)!.title, '1 not done, 2 not sure yet. Accept everything anyway?');
  assert.equal(takeAsk({ missing: 0, doubt: 0, manual: true }, en)!.title, 'Your clone hasn’t checked this yet. Accept anyway?');
});

test('"Ask {name} to check": a long name does not fit a half-width button, rewrite as "Ask them to check"', () => {
  const en = word('en') as never;
  assert.equal(evidenceLabel('Li', en), 'Ask Li to check');
  assert.equal(evidenceLabel('Professor Wang Xiaowen from the marketing department who handles the new website copy', en), 'Ask them to check');
});

test('summary line: zero parts are not written', () => {
  assert.equal(summary(3, 0, 1, tr), 'ask.review.partOk{"n":3}ask.review.commaask.review.partDoubt{"n":1}ask.review.stop');
  assert.equal(summary(4, 0, 0, tr), 'ask.review.allOk{"n":4}');
});

const decs = [
  { decision_id: 'd1', text: 'Export format', chose: 'CSV', options: ['Excel'], by: 'clone' },
  { decision_id: 'd2', text: 'Button position', chose: 'top right', options: ['bottom left'] },
];

test('waiting for you to decide: decide these points first, the four buttons do not show', () => {
  const r = rec([brief(), accept(), deliver(3000, { decisions: decs })], check(4000, ['it_1', 'it_2', 'it_3'].map((item_id) => ({ item_id, verdict: 'ok' }))));
  const d = decisionsOf(r);
  assert.deepEqual(d.map((x) => x.options), [['CSV', 'Excel'], ['top right', 'bottom left']]);
  assert.equal(d[0].kind, 'clone_decided');
  const v = view(r);
  assert.equal(v.decide.open, 2);
  assert.equal(v.bottom, 'decideFirst');
  const picks = pickAllFirst(v.decide.lines, {});
  assert.equal(allPicked(v.decide.lines, picks), true);
  const v2 = view(r, { picks });
  assert.equal(v2.decide.open, 0);
  assert.equal(v2.bottom, 'two');
});

test('decisions awaiting you checked by the computer come first (options included, the clone"s choice differs)', () => {
  const r = rec([brief(), accept(), deliver(3000, { decisions: decs })], check(4000, [{ item_id: 'it_1', verdict: 'ok' }], { decisions: [{ decision_id: 'd1', text: 'Export format', chose: 'CSV', options: ['CSV', 'Excel', 'PDF'], kind: 'differs' }] }));
  assert.deepEqual(decisionsOf(r).map((x) => x.options), [['CSV', 'Excel', 'PDF']]);
});

test('decided: the points where the choice differs are recorded as decided, no change', () => {
  const r = rec([brief(), accept(), deliver(3000, { decisions: decs })]);
  const picks = { d1: { chose: 'Excel' }, d2: { chose: 'top right' } };
  const diffs = differsOf(r, picks);
  assert.deepEqual(diffs, [{ text: 'Export format', chose: 'Excel' }]);
  assert.deepEqual(toldFixed(r, diffs, word('en')), ['Export format: Excel']);
});

test('what accept / accept what is done / ask to check / send back each send', () => {
  const r = rec([brief(), accept(), deliver()], check(4000, [
    { item_id: 'it_1', verdict: 'ok' },
    { item_id: 'it_2', verdict: 'missing', note: 'no date' },
    { item_id: 'it_3', verdict: 'doubt', note: 'did not say how to verify' },
  ]));
  assert.deepEqual(acceptOut(r).items.map((i) => i.verdict), ['ok', 'not_done', 'need_proof']);
  const p = partialOut(r);
  assert.equal(p.outcome, 'accept_partial');
  assert.deepEqual(p.items.map((i) => i.verdict), ['ok', 'moved', 'moved']);
  const e = evidenceOut(r);
  assert.equal(e.outcome, 'needs_evidence');
  assert.equal(e.items[2].note, 'did not say how to verify');
  const v = view(r);
  assert.deepEqual(rejectDefault(v.lines), [], 'nothing is ticked by default for send-back');
  const j = rejectOut(r, ['it_2'], ' file name must have a date ');
  assert.equal(j.note, 'file name must have a date');
  assert.deepEqual(j.items.map((i) => i.verdict), ['ok', 'not_done', 'need_proof']);
});

test('after accepting: white bar, everything accepted; accept what is done: moved-away grey arrows cannot be tapped, with the newly opened thing', () => {
  const a = rec([brief(), accept(), deliver(), review(4000, { outcome: 'accept', items: [{ item_id: 'it_1', verdict: 'ok' }, { item_id: 'it_2', verdict: 'ok' }, { item_id: 'it_3', verdict: 'ok' }] })]);
  const va = view(a);
  assert.equal(va.phase, 'accepted');
  assert.equal(va.bottom, 'continue');
  assert.equal(va.doneNote, true);
  const p = rec([brief(), accept(), deliver(), review(4000, { outcome: 'accept_partial', spinoff_ask_id: 'ask_2', items: [{ item_id: 'it_1', verdict: 'ok' }, { item_id: 'it_2', verdict: 'ok' }, { item_id: 'it_3', verdict: 'moved' }] })]);
  const vp = view(p);
  assert.equal(vp.phase, 'partial');
  assert.equal(vp.lines[2].mark, 'moved');
  assert.equal(vp.lines[2].tap, false);
  assert.equal(vp.spinoff?.ask_id, 'ask_2');
  assert.match(vp.banner.head, /"n":2/);
});

test('asked to check / sent back / decided to change: white bar, text box', () => {
  const e = rec([brief(), accept(), deliver(), review(4000, { outcome: 'needs_evidence', items: [{ item_id: 'it_1', verdict: 'ok' }, { item_id: 'it_2', verdict: 'ok' }, { item_id: 'it_3', verdict: 'need_proof', note: 'did not say how to verify' }] })]);
  assert.equal(view(e).phase, 'evidence');
  assert.equal(view(e).bottom, 'composer');
  const j = rec([brief(), accept(), deliver(), review(4000, { outcome: 'reject', note: 'file name must have a date', items: [{ item_id: 'it_1', verdict: 'ok' }, { item_id: 'it_2', verdict: 'not_done' }, { item_id: 'it_3', verdict: 'ok' }] })]);
  assert.equal(view(j).phase, 'rejected');
  assert.equal(view(j).lines[1].mark, 'missing');
  const t = rec([brief(), accept(), deliver(3000, { decisions: decs }), review(4000, { outcome: 'reject', note: '1 to change', items: [], decisions: [{ decision_id: 'd1', chose: 'Excel' }, { decision_id: 'd2', chose: 'top right' }] })]);
  const vt = view(t);
  assert.equal(vt.phase, 'told');
  assert.equal(vt.decide.lines.length, 2);
  assert.match(vt.banner.head, /"m":1/);
});

test('handed back again: the item asked to check last round was fixed this time, small orange text "added this time"; after two rounds show the suggestion card', () => {
  const r = rec([brief(), accept(), deliver(), review(4000, { outcome: 'needs_evidence', items: [{ item_id: 'it_1', verdict: 'ok' }, { item_id: 'it_2', verdict: 'ok' }, { item_id: 'it_3', verdict: 'need_proof' }] }), deliver(5000)], check(6000, [
    { item_id: 'it_1', verdict: 'ok' },
    { item_id: 'it_2', verdict: 'missing', note: 'still no date', rounds: 2 },
    { item_id: 'it_3', verdict: 'ok' },
  ]));
  const v = view(r);
  assert.equal(v.phase, 'wait');
  // items still not matching go first, then the ones fixed this time, and the ones that were already done go last
  assert.deepEqual(v.lines.map((l) => l.item_id), ['it_2', 'it_3', 'it_1']);
  assert.equal(v.lines[1].fresh, true);
  assert.match(v.lines[1].note!, /filled/);
  assert.match(v.lines[0].note!, /stillOff/);
  assert.equal(v.twice?.n, 2);
  assert.match(v.banner.head, /againOff/);
});

test('background clone in trouble (quota used up): say so clearly, the person can still review by hand', () => {
  const r = rec([brief(), accept(), deliver()], { ai: { outcome: 'quota', at: 4000, purpose: 'review' } });
  const v = view(r);
  assert.equal(v.phase, 'trouble');
  assert.match(v.banner.head, /quota/);
});

test('not a waiting-for-review state: show nothing', () => {
  assert.equal(view(rec([brief(), accept()])).phase, 'other');
});

// ---- Points sent back by the dispatcher (before the merge) ----

test('sent-back point 1: after choosing differently under "waiting for you to decide" and tapping "Decided", not-done and doubtful items do not turn into green checks; the changed point is an empty circle saying "waiting for {name} to change"', () => {
  const evs = [brief(), accept(), deliver(3000, { decisions: decs }), review(4000, { outcome: 'reject', note: '1 to change', items: [], decisions: [{ decision_id: 'd1', chose: 'Excel' }, { decision_id: 'd2', chose: 'top right' }] })];
  const r = rec(evs, check(3500, [
    { item_id: 'it_1', verdict: 'ok' },
    { item_id: 'it_2', verdict: 'missing', note: 'no date' },
    { item_id: 'it_3', verdict: 'doubt', note: 'did not say how to verify' },
  ], { delivery_event_id: evs[2].msg_id }));
  const v = view(r);
  assert.equal(v.phase, 'told');
  assert.deepEqual(v.lines.map((l) => l.mark), ['ok', 'missing', 'doubt']);
  const d1 = v.decide.lines.find((d) => d.decision_id === 'd1')!;
  assert.match(d1.waitFix!, /waitFix.*Excel/);
  assert.equal(v.decide.lines.find((d) => d.decision_id === 'd2')!.waitFix, undefined, 'same choice as what they did, no need to wait for them to change');
  // clone has not checked: draw grey numbers, not counted as done
  const v2 = view(rec(evs));
  assert.ok(v2.lines.every((l) => l.mark === 'num'));
});

test('sent-back point 3: unchecked does not count as done; accept and ask-to-check go by the person"s ticks, nothing ticked cannot be sent; items added after delivery do not count as done', () => {
  const r = rec([brief(), accept(), deliver()], {}, true);
  const v = view(r, { pcOnline: false });
  assert.equal(v.manual, true);
  assert.ok(v.lines.every((l) => l.mark === 'num'));
  // accept what is done: the person ticked it_1, the confirm box and what is sent are the same split
  assert.deepEqual(partSplit(r, ['it_1']), { keep: ['it_1'], move: ['it_2', 'it_3'] });
  assert.deepEqual(partialOut(r, {}, ['it_1']).items.map((i) => i.verdict), ['ok', 'moved', 'moved']);
  assert.deepEqual(partSplit(r, []).keep, [], 'nothing ticked: no done items, accept-what-is-done cannot be tapped');
  // ask to check: the ticked item is checked, the others count as done
  assert.deepEqual(evidenceOut(r, {}, ['it_3']).items.map((i) => [i.item_id, i.verdict]), [['it_3', 'need_proof']], 'unchecked and unticked ones are not written');
  // another item was added after delivery: it does not count as done when accepting
  const added = rec([brief(), accept(), deliver(), review(3500, { type: 'ask.revise', by: 'human', items: [...ITEMS, { item_id: 'it_4', text: 'one more item', level: 'must' }], changes: [{ item_id: 'it_4', from: null, to: 'one more item' }] })]);
  assert.ok(added.f.items.some((i) => i.item_id === 'it_4'), 'an item was added after delivery');
  assert.notEqual(acceptOut(added).items.find((i) => i.item_id === 'it_4')!.verdict, 'ok');
  assert.equal(acceptOut(added).items.find((i) => i.item_id === 'it_1')!.verdict, 'ok');
});

test('sent-back point 4: after asking them to check, not-done items still say "not done", not "you sent back"', () => {
  const e = rec([brief(), accept(), deliver(), review(4000, { outcome: 'needs_evidence', items: [{ item_id: 'it_1', verdict: 'ok' }, { item_id: 'it_2', verdict: 'not_done', note: 'no date' }, { item_id: 'it_3', verdict: 'need_proof' }] })]);
  const ve = view(e);
  assert.match(ve.lines[1].note!, /missingNote/);
  assert.doesNotMatch(ve.lines[1].note!, /backNote/);
  const j = rec([brief(), accept(), deliver(), review(4000, { outcome: 'reject', note: 'needs a date', items: [{ item_id: 'it_1', verdict: 'ok' }, { item_id: 'it_2', verdict: 'not_done' }, { item_id: 'it_3', verdict: 'ok' }] })]);
  assert.match(view(j).lines[1].note!, /backNote/);
});

test('also: the sentence I said in chat when sending back gets "{title} · you sent back N" above it; other messages do not', () => {
  const j = rec([brief(), accept(), deliver(), review(4000, { outcome: 'reject', note: 'needs a date', items: [{ item_id: 'it_1', verdict: 'ok' }, { item_id: 'it_2', verdict: 'not_done' }, { item_id: 'it_3', verdict: 'not_done' }] })]);
  assert.match(rejectSource(j, { dir: 'out', text: 'needs a date', context: { ask_id: j.ask_id } }, tr)!, /backSource.*"n":2/);
  assert.equal(rejectSource(j, { dir: 'out', text: 'other words', context: { ask_id: j.ask_id } }, tr), null);
  assert.equal(rejectSource(j, { dir: 'in', text: 'needs a date', context: { ask_id: j.ask_id } }, tr), null);
});

test('also: they checked and say it really cannot be done, light orange block says "checked, N cannot be done"', () => {
  const r = rec([brief(), accept(), deliver(), review(4000, { outcome: 'needs_evidence', items: [{ item_id: 'it_1', verdict: 'ok' }, { item_id: 'it_2', verdict: 'ok' }, { item_id: 'it_3', verdict: 'need_proof' }] }), deliver(5000)], check(6000, [
    { item_id: 'it_1', verdict: 'ok' },
    { item_id: 'it_2', verdict: 'ok' },
    { item_id: 'it_3', verdict: 'missing', note: 'cannot test on this machine' },
  ]));
  assert.match(view(r).banner.head, /checkedCant.*"n":1/);
});

test('also: a new version agreed in chat after delivery adds the line "Version N · changed by you in chat", and the two-rounds card goes away', () => {
  const evs = [brief(), accept(), deliver(), review(4000, { outcome: 'reject', note: 'x', items: [{ item_id: 'it_2', verdict: 'not_done' }] }), deliver(5000)];
  const said = review(5500, { type: 'ask.revise', by: 'clone', on_behalf_of: 'human', source_msg_id: 'm_chat', items: ITEMS, changes: [{ item_id: 'it_2', from: 'old', to: 'file name includes date' }] });
  const c = check(6000, [{ item_id: 'it_1', verdict: 'ok' }, { item_id: 'it_2', verdict: 'missing', rounds: 2 }, { item_id: 'it_3', verdict: 'ok' }]);
  assert.ok(view(rec(evs, c)).twice, 'before the chat there is a "back and forth twice" card');
  const v = view(rec([...evs, said], c));
  assert.match(v.chatVer!, /chatVer.*"n":2.*file name includes date/);
  assert.equal(v.twice, null);
});

test('sent-back point 2: choices from the previous delivery do not leak into the next (every delivery numbers from dc_1)', () => {
  const first = rec([brief(), accept(), deliver(3000, { decisions: decs })]);
  const store = withPicks({}, first, { d1: { chose: 'Excel' } });
  assert.deepEqual(picksFor(store, first), { d1: { chose: 'Excel' } });
  const again = rec([brief(), accept(), deliver(3000, { decisions: decs }), review(4000, { outcome: 'reject', items: [], note: 'x' }), deliver(5000, { decisions: decs })]);
  assert.deepEqual(picksFor(store, again), {}, 'delivered again: the same d1 is a new point, nothing selected');
  assert.equal(view(again, { picks: picksFor(store, again) }).decide.open, 2);
});

test('re-check point 1: the clone finished checking while the popup was open, send as I ticked (confirm box and what is sent are the same)', () => {
  const evs = [brief(), accept(), deliver()];
  // not checked when opened; by the time of sending the clone has finished (it_1 done, it_2 not done, it_3 doubtful)
  const later = rec(evs, check(4000, [{ item_id: 'it_1', verdict: 'ok' }, { item_id: 'it_2', verdict: 'missing' }, { item_id: 'it_3', verdict: 'doubt' }]));
  assert.deepEqual(evidenceOut(later, {}, ['it_1']).items.map((i) => i.item_id), ['it_1']);
  assert.deepEqual(partialOut(later, {}, ['it_2']).items.map((i) => i.verdict), ['moved', 'ok', 'moved']);
  assert.deepEqual(partSplit(later, ['it_2']), { keep: ['it_2'], move: ['it_1', 'it_3'] });
  assert.deepEqual(rejectOut(later, ['it_3'], 'not good', {}, true).items.map((i) => [i.item_id, i.verdict]), [['it_3', 'not_done']]);
});

test('re-check point 2: unchecked, unticked items are not written in ask-to-check or send-back (not counted as done), the page draws grey numbers', () => {
  const r = rec([brief(), accept(), deliver()]);
  assert.deepEqual(rejectOut(r, ['it_2'], 'not good').items.map((i) => [i.item_id, i.verdict]), [['it_2', 'not_done']]);
  assert.deepEqual(evidenceOut(r).items, []);
  const sent = rec([brief(), accept(), deliver(), review(4000, { outcome: 'reject', note: 'not good', items: [{ item_id: 'it_2', verdict: 'not_done' }] })]);
  assert.deepEqual(view(sent).lines.map((l) => l.mark), ['num', 'missing', 'num']);
  // checked ones are written as checked
  const c = rec([brief(), accept(), deliver()], check(4000, [{ item_id: 'it_1', verdict: 'ok' }]));
  assert.deepEqual(rejectOut(c, ['it_2'], 'x').items.map((i) => [i.item_id, i.verdict]), [['it_1', 'ok'], ['it_2', 'not_done']]);
});

test('they sent mine back (taker side): the sentence they said gets "{title} · {name} sent back" above it', () => {
  const j = { ...rec([brief(), accept(), deliver(), review(4000, { outcome: 'reject', note: 'needs a date', items: [{ item_id: 'it_1', verdict: 'not_done' }] })]), mine: false };
  assert.match(rejectSource(j, { dir: 'in', text: 'needs a date', context: { ask_id: j.ask_id } }, tr, 'Alex')!, / · .*lBack.*Alex/);
  assert.equal(rejectSource(j, { dir: 'out', text: 'needs a date', context: { ask_id: j.ask_id } }, tr, 'Alex'), null);
});

test('the "decided" sentence sent to them uses their language, punctuation too; if their language is unknown use mine', () => {
  const told = (theirs: string | undefined, ui: string) => {
    const at = accept();
    const d = deliver();
    if (theirs) Object.assign(at.body, { lang: 'ja' }), Object.assign(d.body, { lang: theirs });
    const r = rec([brief(ME, { lang: ui }), at, d]);
    const diffs = [{ text: 'Format', chose: 'Excel' }, { text: 'Place', chose: 'top' }];
    return [theirLang(r), toldNote(r, diffs, word(ui)), toldFixed(r, diffs, word(ui))[0]];
  };
  // zh-ok: the sentence is written in the other side's language, and the Chinese punctuation rules are the point of these cases
  assert.deepEqual(told('en', 'zh-CN'), ['en', '2 to change: Format: Excel; Place: top', 'Format: Excel']);
  assert.deepEqual(told('fr', 'zh-CN'), ['fr', '2 à changer : Format : Excel ; Place : top', 'Format : Excel']);
  assert.deepEqual(told('zh-CN', 'en'), ['zh-CN', '要改 2 处：Format：Excel；Place：top', 'Format：Excel']); // zh-ok
  assert.deepEqual(told(undefined, 'zh-CN'), [undefined, '要改 2 处：Format：Excel；Place：top', 'Format：Excel']); // zh-ok
});

test('opening an item: the sentence to send them (in their language) sits under the explanation and is what gets sent; when replaced by a fixed phrase, one more line gives its meaning', () => {
  const items = [
    { item_id: 'it_1', verdict: 'ok' },
    { item_id: 'it_2', verdict: 'missing', note: 'button only shows in one column', say: 'The button only shows in one column' },
    { item_id: 'it_3', verdict: 'doubt', note: 'cannot see the date', say: 'Not sure yet' },
  ];
  const self = { ...check(4000, items), gloss: { 'The button only shows in one column': 'button only shows in one column', 'Not sure yet': 'cannot tell yet whether it works' } };
  const r = rec([brief(), accept(), deliver()], self);
  const lines = view(r).lines;
  const say = ITEMS.map((i) => sayLine(r, lines.find((l) => l.item_id === i.item_id)!, 'Ben', word('en')));
  assert.deepEqual(say, [null, 'What Ben will get: The button only shows in one column', 'What Ben will get: Not sure yet\n\u2063Meaning: cannot tell yet whether it works']);
  // what is shown on screen and what is sent are the same sentence
  for (const [k, i] of evidenceOut(r).items.entries()) if (i.note) assert.ok(say[k]!.includes(i.note), i.note);
  // both sides use the same language (no say), already tapped: not shown
  const same = rec([brief(), accept(), deliver()], check(4000, items.map(({ say: _, ...x }) => x)));
  assert.ok(view(same).lines.every((l) => sayLine(same, l, 'Ben', word('en')) === null));
  const sent = rec([brief(), accept(), deliver(), review(5000, evidenceOut(r))], self);
  assert.ok(view(sent).lines.every((l) => sayLine(sent, l, 'Ben', word('en')) === null));
});
