// The text on the matter cards and the small lines on bubbles in a task window is exact, one matter has only one card, only ones waiting on me turn orange, and ones with activity move to the bottom. Runs against the real English language file.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { foldAsk, type AskEvent } from '../../people/ask/fold.ts';
import { askIdOf, newDraft } from '../../people/ask/drafts.ts';
import { GO_WAIT_MS, type AskRec } from '../../people/ask/book.ts';
import type { AskSelf, Brief, Draft } from '../../people/ask/types.ts';
import { draftTop, saidNote, type ViewOpts } from '../../people/ask/view.ts';
import { askedToAdd, cards, changedLine, inSight, intoLine, matters, sayLabel, weave, type Card, type CardsIn } from './peopleCards.ts';

const LOC = join(import.meta.dirname, '../../i18n/locales');
const en = JSON.parse(readFileSync(join(LOC, 'en.json'), 'utf8'));
const trOf = (d: unknown) => (key: string, v: Record<string, unknown> = {}) => {
  const s = key.split('.').reduce((o: any, k) => o?.[k], d);
  assert.equal(typeof s, 'string', `missing ${key}`);
  return (s as string).replace(/\{\{(\w+)\}\}/g, (_, k) => (assert.notEqual(v[k], undefined, `${key} not given ${k}`), String(v[k])));
};
const tr = trOf(en);
const ME = 'a_me';
const LI = 'a_li';
// 2026-12-09 is a Wednesday, 10:00
const NOW = new Date(2026, 11, 9, 10, 0).getTime();
const at = (h: number, m = 0) => new Date(2026, 11, 9, h, m).getTime();
const O: ViewOpts = { tr, now: NOW, nameOf: (a) => ({ [LI]: 'Leo', a_wang: 'Sam Wu' })[a] ?? 'Me', awake: () => true };
const FRI = new Date(2026, 11, 11, 18).toISOString();
const MON = new Date(2026, 11, 14, 18).toISOString();
const item = (n: number, text: string) => ({ item_id: `it_${n}`, text, level: 'must' as const });
const B: Brief = { title: 'Add a contacts row to the usage page', one_line: 'Add a "Contacts" row to the usage page so you can see who the money goes to.', want: 'Add a row', estimate: 'half a day', due_at: FRI, project_hint: 'CouchShip', your_choices: ['a', 'b', 'c'], items: [item(1, 'A contacts row'), item(2, 'Amounts converted at API prices'), item(3, 'Tap to see each task'), item(4, 'iPhone only')] };

let n = 0;
const ev = (from: string, ms: number, body: Record<string, unknown>): AskEvent => ({ msg_id: `m_${++n}`, server_ms: ms, from_account: from, body: { ask_id: 'ask_1', by: 'human', role: from === ME ? 'sender' : 'taker', ...body } });
const brief = () => ev(ME, at(9), { type: 'ask.brief', ...B });
const accept = () => ev(LI, at(9, 10), { type: 'ask.accept' });
const deliver = (ms = at(9, 40), x: object = {}) => ev(LI, ms, { type: 'ask.deliver', items: B.items.map((i, k) => ({ item_id: i.item_id, result: k < 3 ? 'done' : 'unknown', where: 'a', how_verified: 'b' })), ...x });
const rec = (events: AskEvent[], self: AskSelf = {}, mine = true): AskRec => ({ ask_id: 'ask_1', peer: LI, mine, events, f: foldAsk(events, mine ? { sender: ME, taker: LI } : { sender: LI, taker: ME }), self: { project: 'CouchShip', ...self } });
const base: CardsIn = { asks: [], drafts: [], project: 'CouchShip', outAt: () => undefined, isHere: () => true, waiting: () => false, revisionOf: () => undefined, takerRow: () => null };
const one = (x: Partial<CardsIn>, o = O): Card => {
  const list = cards({ ...base, ...x }, o);
  assert.equal(list.length, 1, 'one card per matter');
  return list[0];
};
const draft = (x: Partial<Draft> = {}): Draft => ({ ...newDraft({ draft_id: 'dr_1', to: LI, said: 'Give this to Leo, needed by Friday', project_name: 'CouchShip', now: at(9) }), stage: 'ready', brief: B, origin_task_id: 't_a', ...x });
const acts = (c: Card) => c.acts.map((a) => (a.main ? `[${a.label}]` : a.label));

test('written and waiting for me to send: orange text, who it is entrusted to, estimate and due date, how many items, nothing the clone added, two buttons; one more line when the person is not yet added', () => {
  const c = one({ drafts: [draft()] });
  assert.deepEqual([c.warm, c.open, c.head, c.sub, c.title, c.body, c.items, c.small, acts(c)], [true, true, 'Ready for you to send', 'For Leo · Est. half a day · Due Friday', 'Add a contacts row to the usage page', B.one_line, 4, ['Based on what you said and your 3 answers. Your clone added nothing.'], ['Change', '[Send to Leo]']]);
  assert.deepEqual(one({ drafts: [draft()], isHere: () => false }).small.at(-1), 'Sending adds Leo to this window');
  assert.deepEqual(one({ drafts: [draft({ brief: { ...B, your_choices: undefined, due_at: undefined } })] }).sub, 'For Leo · Est. half a day · No due date');
  assert.equal(draftTop(draft({ adds_to_window: true }), O).body.split('\n').at(-1), 'Sending adds Leo to this window', 'also written when that one is opened from the Contacts side');
  // Does not match what I said: say how many places, which item, with a button to fix it on the spot
  const off = one({ drafts: [draft({ mismatches: [{ item_id: 'it_4', text: 'x', kind: 'invented' }] })] });
  assert.deepEqual([off.small, off.notes], [['It’s written up, but 1 things differ from what you said'], [{ text: 'iPhone only: You didn’t say this. Your clone added it', fix: { index: 0, label: 'Remove' } }]]);
  assert.deepEqual(acts(off), ['Change', '[Send to Leo]'], 'can be sent even if not handled');
});

test('edit done: done and waiting for you to send, the grey text is the edited one, says which places changed, the two buttons as before; still the same card', () => {
  const nb = { ...B, due_at: MON, items: [...B.items.slice(0, 3), item(4, 'iPad only')] };
  const c = one({ drafts: [draft({ brief: nb, edit: { said: '' }, changes: [{ field: 'due_at', from: FRI, to: MON }, { item_id: 'it_4', from: 'iPhone only', to: 'iPad only' }] })] });
  assert.deepEqual([c.head, c.sub, c.changed, acts(c), c.small], ['Changed, ready for you to send', 'For Leo · Est. half a day · Due next Monday', 'Just changed: Due Friday → Due next Monday; item 4 is now “iPad only”.', ['Change', '[Send to Leo]'], []]);
  assert.equal(c.key, one({ drafts: [draft()] }).key);
  assert.equal(changedLine([{ item_id: 'it_9', from: 'the old one', to: null }, { item_id: 'it_1', from: null, to: 'the new one' }, { field: 'want', from: 'a', to: 'b' }, { field: 'one_line', from: 'a', to: 'b' }, { field: 'estimate', from: 'half a day', to: 'a day' }], ['it_1'], O), 'Just changed: removed “the old one”; added item 1 “the new one”; What’s needed changed; Est. half a day → Est. a day.');
});

test('still writing, needs to ask me, failed: one line; the one asking me turns orange; no spinner when the computer is asleep', () => {
  const w = one({ drafts: [draft({ stage: 'writing' })] });
  assert.deepEqual([w.open, w.warm, w.spin, w.sub], [false, false, true, 'For Leo · Your clone is writing']);
  const zz = one({ drafts: [draft({ stage: 'writing' })] }, { ...O, awake: () => false });
  assert.deepEqual([zz.spin, zz.sub], [undefined, 'For Leo · Computer asleep. Continues when it wakes']);
  const q = one({ drafts: [draft({ stage: 'asking', questions: [{ question_id: 'q', text: 'Which day?', options: [] }] })] });
  assert.deepEqual([q.warm, q.head, acts(q)], [true, '1 questions for you', ['[Answer]']]);
  const bad = one({ drafts: [draft({ stage: 'writing', trouble: { outcome: 'failed', at: 1 } })] });
  assert.deepEqual([bad.spin, acts(bad)], [undefined, ['Try again']]);
  assert.deepEqual(cards({ ...base, drafts: [draft({ stage: 'sent' }), draft({ stage: 'dropped' })] }, O), []);
});

test('after sending it collapses to one line: delivered -> in progress with a progress ring; the same card as the draft', () => {
  const c = one({ asks: [rec([brief()])] });
  assert.deepEqual([c.open, c.warm, c.sub, c.title, c.acts], [false, false, 'For Leo · Sent. Waiting for Leo', B.title, []]);
  const w = one({ asks: [rec([brief(), accept(), ev(LI, at(9, 20), { type: 'ask.progress', text: 'x', item_states: { it_1: 'done' } })])] });
  assert.deepEqual([w.open, w.sub, w.progress], [false, 'For Leo · Leo is on it', { done: 1, total: 4 }]);
  assert.equal(one({ asks: [rec([brief()])], waiting: () => true }).sub, 'For Leo · Will send once you’re online');
  assert.equal(one({ asks: [rec([brief()], { project: 'Another project' })] }).sub, 'Another project · For Leo · Sent. Waiting for Leo', 'written only when it is not this window\'s project');
  const id = askIdOf('dr_1');
  assert.equal(one({ drafts: [draft()] }).key, id, 'after sending it is still the same card, with no flash of swapping to another');
});

test('delivered: orange, how many items were checked one by one, go and accept; one delivered directly by his clone is not nagged', () => {
  const d = deliver();
  const check = { at: at(9, 45), delivery_event_id: d.msg_id, items: B.items.map((i, k) => ({ item_id: i.item_id, verdict: k < 3 ? 'ok' : 'doubt' })) };
  const c = one({ asks: [rec([brief(), accept(), d], { check })] });
  assert.deepEqual([c.warm, c.open, c.head, c.sub, c.body, acts(c), c.at], [true, true, 'Leo delivered. Take a look', 'For Leo · Due Friday', 'Your clone checked each item: 3 done, 1 not sure yet.', ['[Review]'], at(9, 45)]);
  const quiet = one({ asks: [rec([brief(), accept(), deliver(at(9, 40), { by: 'clone' })])] });
  assert.deepEqual([quiet.warm, quiet.open], [false, false]);
});

test('after accepting: white, Claude has not looked yet, one light button; once tapped say handed over; asleep or failed are written as they are', () => {
  const d = deliver();
  const ok = (go?: AskSelf['go']) => one({ asks: [rec([brief(), accept(), d, ev(ME, at(9, 50), { type: 'ask.review', outcome: 'accept', items: [] })], go ? { go } : {})] });
  const c = ok();
  assert.deepEqual([c.warm, c.open, c.sub, c.body, acts(c)], [false, true, 'For Leo · You accepted the result', 'Claude hasn’t seen what Leo delivered. It gets it only when you tap.', ['Let Claude continue']]);
  const go = { id: 'x', delivery: d.msg_id, n: 1, task_id: 't_a', at: NOW - 1000, sent: true, tries: 1 };
  assert.deepEqual([ok({ ...go, done: 1 }).small, ok({ ...go, done: 1 }).acts, ok({ ...go, done: 1 }).body], [['Given to Claude'], [], undefined]);
  assert.deepEqual([ok(go).small, ok(go).acts], [['Giving it to Claude'], []], 'the computer has not said it is done: not written as handed over');
  // Tapped on another phone: likewise no button any more; put back only after a long silence
  assert.deepEqual([ok({ ...go, remote: true }).acts, ok({ ...go, remote: true, done: 1 }).small], [[], ['Given to Claude']]);
  assert.deepEqual(acts(ok({ ...go, remote: true, at: NOW - GO_WAIT_MS - 1 })), ['Let Claude continue']);
  assert.deepEqual(acts(ok({ ...go, delivery: 'previous delivery', done: 1 })), ['Let Claude continue'], 'it refers to a different delivery');
  assert.deepEqual([ok({ ...go, sent: false }).small, ok({ ...go, sent: false }).acts], [['Your computer is asleep. Claude gets it when it wakes'], []], 'not dispatched is not written as handed over');
  const bad = ok({ ...go, fail: { outcome: 'refused', text: 'That task is no longer on this computer' } });
  assert.deepEqual([bad.small, acts(bad)], [['That task is no longer on this computer'], ['Let Claude continue']]);
  assert.deepEqual(ok({ ...go, fail: { outcome: 'silent' } }).small, ['No reply from your computer yet. Tap again']);
  assert.deepEqual(ok({ ...go, fail: { outcome: 'unsupported' } }).small, ['Update OpenPeas on your computer first']);
  assert.deepEqual(ok({ ...go, fail: { outcome: 'failed' } }).small, ['That didn’t go through. Tap again']);
});

test('the sentence "Let Claude carry on" gives Claude contains nothing the other person wrote (the name is also one he chose himself)', () => {
  for (const f of readdirSync(LOC).filter((x) => x.endsWith('.json'))) assert.doesNotMatch(JSON.parse(readFileSync(join(LOC, f), 'utf8')).task.people.goOnText, /\{\{/, f);
});

test('not accepted: orange, what he said or no reason given, "Got it" and "Entrust to someone else"; once "Got it" is tapped or another person is chosen it collapses to one line', () => {
  const no = (reason?: string, self: AskSelf = {}) => one({ asks: [rec([brief(), ev(LI, at(9, 20), { type: 'ask.decline', ...(reason ? { reason } : {}) })], self)] });
  const c = no('This week is full');
  assert.deepEqual([c.warm, c.head, c.sub, c.words, acts(c)], [true, 'Leo didn’t accept', 'For Leo', 'Leo said: “This week is full”', ['Got it', '[Ask someone else]']]);
  assert.equal(no().body, 'Leo didn’t say why.');
  assert.deepEqual([no('x', { known: 'm' }).open, no('x', { known: 'm' }).sub], [false, 'For Leo · Leo didn’t accept']);
  assert.equal(no('x', { known: 'm', replaced_by: { ask_id: 'ask_2', peer: 'a_wang' } }).sub, 'For Leo · Now for Sam Wu');
  assert.equal(one({ asks: [rec([brief(), ev(ME, at(9, 20), { type: 'ask.cancel' })])] }).sub, 'For Leo · You canceled this task');
  assert.equal(one({ drafts: [draft({ swap: { ask_id: 'ask_1', peer: LI, revised: false }, to: 'a_wang' })] }).acts[0].act, 'editPage', 'the Claude in the window does not know about a matter handed to someone else, so it goes to its own page to edit');
});

test('he asks me, a change request edited: also the same card, no extra card', () => {
  const q = ev(LI, at(9, 20), { type: 'ask.question', question_id: 'q_1', text: 'How many days?', to: 'human' });
  const c = one({ asks: [rec([brief(), accept(), q])] });
  assert.deepEqual([c.warm, c.head, c.acts.map((a) => a.act)], [true, 'Leo asked you 1 questions', ['reply']]);
  const rev = draft({ draft_id: 'dr_2', origin_task_id: undefined, revise_of: { ask_id: 'ask_1', version: 1 }, brief: { ...B, due_at: MON }, edit: { said: 'a few days later' }, changes: [{ field: 'due_at', from: FRI, to: MON }] });
  const x = one({ asks: [rec([brief(), accept()])], drafts: [rev], revisionOf: () => rev });
  assert.deepEqual([x.key, x.head, x.changed, x.acts.map((a) => a.act)], ['ask_1', 'Changed, ready for you to send', 'Just changed: Due Friday → Due next Monday.', ['edit', 'sendRev']]);
  const same = draft({ draft_id: 'dr_2', revise_of: { ask_id: 'ask_1', version: 1 } });
  assert.deepEqual(one({ asks: [rec([brief(), accept()])], revisionOf: () => same }).acts.map((a) => a.act), ['dropRev'], 'nothing to change means no "Send"');
});

test('after removal: the card stays where it was with one more line; later activity does not come in, does not move, and leaves no stale button', () => {
  const before = [brief(), accept()];
  const out = at(9, 30);
  const same = one({ asks: [rec(before)], outAt: () => out });
  assert.deepEqual([same.elsewhere, same.sub, same.at], [true, 'For Leo · Leo is on it', at(9, 10)]);
  const later = one({ asks: [rec([...before, deliver()])], outAt: () => out });
  assert.deepEqual([later.elsewhere, later.warm, later.open, later.sub, later.acts, later.at], [true, false, false, 'For Leo · Leo is on it', [], at(9, 10)]);
  // At the moment of removal it was waiting for my acceptance and was later completed elsewhere: also no button left
  const d = one({ asks: [rec([...before, deliver(at(9, 20)), ev(ME, at(9, 50), { type: 'ask.review', outcome: 'accept', items: [] })])], outAt: () => out });
  assert.deepEqual([d.open, d.acts, d.sub], [false, [], 'For Leo · Leo delivered. Take a look']);
  // Still waiting on me with no other change: can still go and accept
  assert.deepEqual(acts(one({ asks: [rec([...before, deliver(at(9, 20))])], outAt: () => out })), ['[Review]']);
});

test('what he entrusted to me and is opened in this window: say who assigned it', () => {
  const r = rec([ev(LI, at(9), { type: 'ask.brief', ...B, role: 'sender' }), ev(ME, at(9, 10), { type: 'ask.accept', role: 'taker' })], { task_id: 't_a' }, false);
  assert.deepEqual([one({ asks: [r] }).sub, one({ asks: [r] }).open], ['From Leo', false]);
  const row = { ask_id: 'ask_1', line1: '', title: B.title, line3: 'Done, ready for you to deliver', urgent: true, button: 'Go look', at: 1 };
  const c = one({ asks: [r], takerRow: () => row });
  assert.deepEqual([c.warm, c.head, c.sub, acts(c)], [true, 'Done, ready for you to deliver', 'From Leo', ['[Go look]']]);
});

test('the small text above and below a bubble', () => {
  const m = (x: object) => ({ dir: 'out' as const, by: 'human' as const, peer: LI, ...x });
  assert.equal(sayLabel(m({}), null, O), 'To Leo');
  assert.equal(sayLabel(m({}), B.title, O), 'To Leo · Add a contacts row to the usage page');
  assert.equal(sayLabel(m({ dir: 'in' }), null, O), 'Leo');
  assert.equal(sayLabel(m({ dir: 'in' }), B.title, O), 'Leo · Add a contacts row to the usage page');
  assert.equal(sayLabel(m({ dir: 'in', by: 'clone' }), null, O), 'Leo\'s clone', 'what the clone says is not written as said by the person himself');
  assert.equal(sayLabel(m({ by: 'clone' }), null, O), 'Your clone');
  const r = rec([brief(), accept(), ev(ME, at(9, 20), { type: 'ask.revise', by: 'clone', on_behalf_of: 'human', source_msg_id: 'm_said', source_account: ME, items: [...B.items, item(5, 'also write')], changes: [{ item_id: 'it_5', from: null, to: 'also write' }] })]);
  const note = saidNote({ msg_id: 'm_said', dir: 'out', by: 'human', type: 'chat.say', state: 'sent', peer: LI, context: { ask_id: 'ask_1' } }, { asks: [r] }, O);
  assert.equal(intoLine(note, B.title, false, O)?.text, 'Added to “Add a contacts row to the usage page”, version 2');
  assert.equal(intoLine(null, B.title, false, O), null, 'ones that are not change requests do not show this line');
});

test('which matter it is attached to: only ones related to him and not done are listed, most recently dispatched first', () => {
  const r = (id: string, ms: number, peer = LI, end = false): AskRec => ({ ...rec([ev(ME, ms, { type: 'ask.brief', ...B, title: id }), ...(end ? [ev(ME, ms + 1, { type: 'ask.cancel' })] : [])]), ask_id: id, peer });
  assert.deepEqual(matters([r('early', at(8)), r('late', at(9)), r('cancelled', at(9, 30), LI, true), r('theirs', at(9, 40), 'a_wang')], LI), [{ ask_id: 'late', title: 'late' }, { ask_id: 'early', title: 'early' }]);
});

test('interleaving: what people say follows time; a matter card with activity sits at the bottom, Claude carrying on cannot push it above, it moves up only when I speak again; order always follows time', () => {
  const say = (a: number) => ({ at: a, card: false, id: `s${a}` });
  const card = (a: number) => ({ at: a, card: true, id: `c${a}` });
  const ids = (w: ReturnType<typeof weave<ReturnType<typeof say>>>) => [[...w.before].map(([k, v]) => [k, v.map((x) => x.id)]), w.tail.map((x) => x.id)];
  // 0 I say 10, 1 Claude 20, 2 Claude 30, 3 I say 40, 4 Claude 50
  const times = [10, 20, 30, 40, 50];
  const you = [true, false, false, true, false];
  assert.deepEqual(ids(weave([say(15), card(15)], times, you)), [[[1, ['s15']], [3, ['c15']]], []]);
  assert.deepEqual(ids(weave([card(45)], times, you)), [[], ['c45']], 'Claude\'s "written" sentence is above the card');
  assert.deepEqual(ids(weave([say(25), card(15)], times, you)), [[[2, ['c15', 's25']]], []], 'a later sentence never jumps above an earlier card');
  assert.deepEqual(ids(weave([card(60), say(55)], times, you)), [[], ['s55', 'c60']]);
  assert.deepEqual(ids(weave([say(5)], [NaN, 20], [true, false])), [[[1, ['s5']]], []], 'a row whose time is unavailable is not compared');
  assert.deepEqual(ids(weave([say(1)], [], [])), [[], ['s1']], 'shown first even if the conversation has not arrived');
});

test('earlier conversation not fetched yet: words from days ago do not pile at the top, ones waiting on me are still shown; once all is fetched everything appears', () => {
  const xs = [{ at: 1 }, { at: 2, warm: true }, { at: 20 }];
  assert.deepEqual(inSight(xs, [NaN, 10, 30], true).map((x) => x.at), [2, 20]);
  assert.equal(inSight(xs, [10], false).length, 3);
  assert.equal(inSight(xs, [], true).length, 3, 'not one conversation row has arrived: show them first');
});

test('Claude says someone is not yet a contact: in all six languages the name is recognized from the fixed sentence, other words are not', () => {
  for (const f of readdirSync(LOC).filter((x) => x.endsWith('.json'))) {
    const t = trOf(JSON.parse(readFileSync(join(LOC, f), 'utf8')));
    const line = t('task.people.notContact', { name: 'Alex Wang' });
    assert.equal(askedToAdd(line, t), 'Alex Wang', f);
    assert.equal(askedToAdd(`Let me take a look.\n${line}\n`, t), 'Alex Wang', f);
    assert.equal(askedToAdd('All done, everything is changed.', t), null, f);
  }
  assert.equal(askedToAdd('Not your contact yet; add them first.', tr), null, 'no name does not count');
});

test('every text used on the screen exists in all six languages', () => {
  const src = ['peopleMenu.tsx', 'peopleTalk.tsx', 'peopleWriter.tsx', 'peopleCards.ts', 'TaskDetailScreen.tsx'].map((f) => readFileSync(join(import.meta.dirname, f), 'utf8')).join('\n');
  const keys = new Set([...src.matchAll(/'((?:task\.people|ask|contactChat|contactProfile)\.[A-Za-z.]+)'/g)].map((m) => m[1]).filter((k) => k !== 'ask.giveup' && k !== 'ask.brief'));
  assert.ok(keys.size > 60);
  for (const f of readdirSync(LOC).filter((x) => x.endsWith('.json'))) {
    const d = JSON.parse(readFileSync(join(LOC, f), 'utf8'));
    for (const k of keys) assert.equal(typeof k.split('.').reduce((o: any, x) => o?.[x], d) === 'string' || typeof k.split('.').reduce((o: any, x, i, a) => (i === a.length - 1 ? o?.[`${x}_other`] : o?.[x]), d) === 'string', true, `${f} is missing ${k}`);
    for (const k of Object.keys(en.task.people)) assert.ok(src.includes(`task.people.${k}'`), `${k} is not used`);
  }
});

test('a user with no contacts: nothing extra in the conversation; "···" only gains one "Add person" row and the original rows keep their order', () => {
  assert.deepEqual(cards(base, O), []);
  const w = weave([], [1, 2], [true, false]);
  assert.deepEqual([w.before.size, w.tail], [0, []]);
  const menu = readFileSync(join(import.meta.dirname, 'MenuSheets.tsx'), 'utf8');
  const body = menu.slice(menu.lastIndexOf('<Sheet grouped'));
  const rows = ['{p.people}', '<TierRow', "'detail.changes'", "'detail.used'", "'menu.compact'", "'menu.slash'", "'menu.hide'"].map((x) => body.indexOf(x));
  assert.ok(rows.every((x, i) => x > 0 && (i === 0 || x > rows[i - 1])), rows.join());
  const talk = readFileSync(join(import.meta.dirname, 'peopleTalk.tsx'), 'utf8');
  assert.match(talk, /const on = contacts\.length > 0 && !!win\.task_id;/, 'without contacts do not read the store');
  assert.match(talk, /useWindowTalk\(win, on\)/);
});

test('tapping "Add contact" when there are no contacts: push a page over this task, return here after adding; the sheets of the two pages never pop up together', () => {
  const read = (f: string) => readFileSync(join(import.meta.dirname, f), 'utf8');
  assert.doesNotMatch(read('peopleMenu.tsx') + read('peopleTalk.tsx'), /popToTop|screen: 'Contacts'/, 'no longer jumps away');
  assert.match(read('TaskDetailScreen.tsx'), /const addContact = \(\) => navigation\.navigate\('AddContact'\);/);
  assert.match(read('TaskDetailScreen.tsx'), /onAddContact: addContact/);
  const flow = read('../contacts/AddContactSheet.tsx');
  assert.match(flow, /const on = open && host === at;/);
  assert.match(flow, /<Sheet visible=\{on\}/);
  const page = read('../contacts/AddContactScreen.tsx');
  assert.match(page, /addFlow\.enter\(at\);\n    return \(\) => addFlow\.leave\(at\);/, 'after scanning the code come back and continue on this page');
  assert.match(page, /<AddContactHost at=\{at\} \/>/);
});
