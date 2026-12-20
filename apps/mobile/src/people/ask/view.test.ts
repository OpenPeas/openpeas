// What a matter writes in each place: run against the real English language file, a missing key fails; the original wording follows the screen specs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { readAskMe, type AskRec } from './book.ts';
import { newDraft } from './drafts.ts';
import { planDue } from './due.ts';
import { foldAsk, type AskEvent } from './fold.ts';
import type { AskSelf, Brief, Draft, SaidRead } from './types.ts';
import { answersOf, answerText, askingMe, askRow, backLines, byDays, checkLine, costLine, coveredWords, declineLines, draftNotes, draftRow, draftTop, dueLabel, entrustedTasks, fullText, fullView, headLine, howChecked, itemRows, itemsHead, logRows, asMine, partsOf, questionGroups, reviewing, saidNote, sinceLine, stoppedLine, topOf, troubleLine, versionLine, waitingMe, type ViewOpts } from './view.ts';

const LOC = join(import.meta.dirname, '..', '..', 'i18n', 'locales');
const en = JSON.parse(readFileSync(join(LOC, 'en.json'), 'utf8'));
const tr = (key: string, v: Record<string, unknown> = {}) => {
  // English plural rule, as the app does it: a count of exactly 1 uses `key_one` when the language file has it
  const get = (k: string) => k.split('.').reduce((o: any, x) => o?.[x], en);
  const one = Number(v.n ?? v.count) === 1 ? get(`${key}_one`) : undefined;
  const s = typeof one === 'string' ? one : get(key);
  assert.equal(typeof s, 'string', `missing ${key}`);
  const out = (s as string).replace(/\{\{(\w+)\}\}/g, (_, k) => (assert.notEqual(v[k], undefined, `${key} was not given ${k}`), String(v[k])));
  return out;
};
const ME = 'a_me';
const LI = 'a_li';
const WANG = 'a_wang';
// 2026-12-09 is a Wednesday, 10:00
const NOW = new Date(2026, 11, 9, 10, 0).getTime();
const at = (h: number, m = 0, d = 9) => new Date(2026, 11, d, h, m).getTime();
const O: ViewOpts = { tr, now: NOW, nameOf: (a) => ({ [LI]: 'Li Qin', [WANG]: 'Xiao Wang' })[a] ?? 'Me', awake: () => true };
const FRI = new Date(2026, 11, 11, 18, 0).toISOString();
const B: Brief = { title: 'iPad export button', one_line: 'Fix it and add the date', want: 'Make the button visible', careful: 'Do not touch iPhone', estimate: 'half a day', due_at: FRI, decider: 'sender', project_hint: '261105-Bramble', items: [{ item_id: 'it_1', text: 'Button is visible', level: 'must' }, { item_id: 'it_2', text: 'Keep old data 30 days', level: 'nice' }], fixed: ['Filename stays'], your_choices: ['With date'], origin_said: 'The button is gone, please fix it' };

let n = 0;
const ev = (from: string, ms: number, body: Record<string, unknown>, id = `m_${++n}`): AskEvent => ({ msg_id: id, server_ms: ms, from_account: from, body: { ask_id: 'ask_1', by: 'human', role: from === ME ? 'sender' : 'taker', ...body } });
const brief = () => ev(ME, at(9, 0), { type: 'ask.brief', ...B }, 'm_brief');
const rec = (events: AskEvent[], self: AskRec['self'] = {}, mine = true): AskRec => ({ ask_id: 'ask_1', peer: LI, mine, events, f: foldAsk(events, mine ? { sender: ME, taker: LI } : { sender: LI, taker: ME }), self });
const accept = () => ev(LI, at(9, 10), { type: 'ask.accept' });
const line = (r: AskRec, o: Partial<Parameters<typeof askRow>[1]> = {}) => askRow(r, { ...O, ...o });

test('deadline: today, tomorrow, the day this week, the day next week, month and day; if none written it says no deadline was given', () => {
  const d = (day: number, mon = 11) => dueLabel(new Date(2026, mon, day, 18).toISOString(), O);
  assert.deepEqual([d(9), d(10), d(11), d(13), d(14), d(20), d(21)], ['Due today', 'Due tomorrow', 'Due Friday', 'Due Sunday', 'Due next Monday', 'Due next Sunday', 'Due 12/21']);
  // Monday to Sunday counts as one week: if today is Saturday, Sunday is "due tomorrow" and Monday is next week's; if today is Sunday, Monday says "due tomorrow" and Tuesday says "due next Tuesday"
  const on = (now: Date, at: Date) => dueLabel(at.toISOString(), { ...O, now: now.getTime() });
  const sat = new Date(2026, 11, 12, 10);
  assert.deepEqual([13, 14, 18, 20, 21].map((x) => on(sat, new Date(2026, 11, x, 9))), ['Due tomorrow', 'Due next Monday', 'Due next Friday', 'Due next Sunday', 'Due 12/21']);
  assert.deepEqual([14, 15].map((x) => on(new Date(2026, 11, 13, 10), new Date(2026, 11, x, 9))), ['Due tomorrow', 'Due next Tuesday']);
  assert.equal(on(sat, new Date(2026, 11, 10, 9)), 'Due 12/10', 'past the date it still says the real day');
  assert.equal(dueLabel(undefined, O), undefined);
  assert.equal(headLine(B, 'Li Qin', 'sent', O), 'For Li Qin · Est. half a day · Due Friday');
  assert.equal(headLine({}, 'Li Qin', 'draft', O), 'For Li Qin · No due date');
  assert.equal(headLine(B, 'Li Qin', 'taken', O), 'From Li Qin · Est. half a day · Due Friday');
});

test('top box, draft: looking shows a spinner -> some questions to answer -> writing -> written, go and look; a problem does not turn orange; sent and requirement changes do not take another row', () => {
  const base = newDraft({ draft_id: 'dr_1', to: LI, said: 'The button is gone, please fix it', project: 'p', project_name: '261105-Bramble', now: NOW });
  const row = (x: Partial<Draft>, o = O) => draftRow({ ...base, ...x }, o);
  assert.deepEqual(row({}), { ask_id: 'dr_1', line1: 'Bramble · For Li Qin', title: 'The button is gone, please fix it', at: NOW, line3: 'Your clone is looking', urgent: false, spinning: true });
  const q = { question_id: 'q', text: '?', options: [] };
  assert.deepEqual([row({ stage: 'asking', questions: [q, q, q], early_title: 'Task name' })!.line3, row({ stage: 'asking', questions: [q, q, q], early_title: 'Task name' })!.title, row({ stage: 'asking', questions: [q] })!.button], ['3 questions for you', 'Task name', 'Answer']);
  assert.equal(row({ stage: 'writing' })!.line3, 'Your clone is writing');
  const ready = row({ stage: 'ready', brief: B })!;
  assert.deepEqual([ready.line3, ready.button, ready.urgent, ready.title], ['Ready for you to send', 'View', true, 'iPad export button']);
  assert.equal(row({}, { ...O, awake: () => false })!.line3, 'Computer asleep. Continues when it wakes');
  const bad = row({ trouble: { outcome: 'failed', at: NOW } })!;
  assert.deepEqual([bad.line3, bad.urgent, bad.spinning], ['That didn’t work. Tap to try again', false, undefined]);
  assert.equal(row({ trouble: { outcome: 'quota', at: NOW } })!.line3, 'Out of usage. Resumes when it resets');
  assert.equal(row({ trouble: { outcome: 'quota', at: NOW, resets_at: new Date(at(21)).toISOString() } })!.line3, 'Out of usage. Resumes 21:00');
  assert.equal(row({ stage: 'sent' }), null);
  assert.equal(row({ revise_of: { ask_id: 'ask_1', version: 1 } }), null);
});

test('top box, how each step reads after delegating; finished ones and ones where "got it" was tapped are not listed', () => {
  const sent = line(rec([brief()]))!;
  assert.deepEqual([sent.line1, sent.title, sent.line3, sent.urgent, sent.button], ['Bramble · For Li Qin', 'iPad export button', 'Sent. Waiting for Li Qin', false, undefined]);
  assert.equal(line(rec([brief()]), { waiting: true })!.line3, tr('contactChat.waiting'));
  assert.equal(line(rec([brief()]), { unreachable: () => true })!.line3, 'Li Qin can’t get your messages right now');
  const asked = ev(LI, at(9, 5), { type: 'ask.question', by: 'clone', question_id: 'q1', text: 'With the date?' });
  assert.equal(line(rec([brief(), asked]))!.line3, 'Li Qin’s clone is asking questions');
  const work = line(rec([brief(), accept(), ev(LI, at(9, 30), { type: 'ask.progress', text: 'One done', item_states: { it_1: 'done' } })]))!;
  assert.deepEqual([work.line1, work.line3, work.progress, work.urgent], ['Bramble · Due Friday', 'Li Qin is on it', { done: 1, total: 2 }, false]);
  const no = line(rec([brief(), ev(LI, at(9, 5), { type: 'ask.decline', reason: 'Fully booked' })]))!;
  assert.deepEqual([no.line3, no.button, no.urgent], ['Li Qin didn’t accept', 'View', true]);
  assert.equal(line(rec([brief(), ev(LI, at(9, 5), { type: 'ask.decline' })], { known: 'x' })), null);
  const del = [brief(), accept(), ev(LI, at(9, 40), { type: 'ask.deliver', summary: '', items: [{ item_id: 'it_1', result: 'done' }, { item_id: 'it_2', result: 'done' }] })];
  assert.deepEqual([line(rec(del))!.line3, line(rec(del))!.button], ['Li Qin delivered. Take a look', 'Review']);
  const again = (outcome: string) => [...del, ev(ME, at(9, 45), { type: 'ask.review', outcome, items: [] }), ev(LI, at(9, 50), { type: 'ask.deliver', items: [] })];
  assert.equal(line(rec(again('needs_evidence')))!.line3, 'Li Qin checked. Take a look');
  assert.equal(line(rec(again('reject')))!.line3, 'Li Qin fixed it. Take a look');
  assert.equal(line(rec([brief(), ev(ME, at(9, 5), { type: 'ask.cancel' })])), null);
  // Finished: first mark one line "done", not listed once seen (the sending side follows the receiving side)
  const took = [...del, ev(ME, at(9, 45), { type: 'ask.review', outcome: 'accept', items: [] })];
  const fin = line(rec(took))!;
  assert.deepEqual([fin.line3, fin.done, fin.urgent], ['Li Qin finished · You accepted it', true, false]);
  assert.equal(line(rec(took, { done_seen: true })), null);
  assert.equal(line(rec([brief()], {}, false)), null);
});

const Q1 = (o: Record<string, unknown> = {}) => ev(LI, at(9, 20), { type: 'ask.question', by: 'clone', question_id: 'q1', text: 'Should the export include costs?', about_item_id: 'it_1', options: [{ label: 'Include', description: 'One more column' }, 'Leave out'], ...o });
const ESC = () => ev(ME, at(9, 21), { type: 'ask.escalate', by: 'clone', question_id: 'q1' });

test('2026-12-19: my clone put their question to me in my words with answers to tap; what it answered on its own call is listed so I can change it', () => {
  const askMe = { q1: { text: 'Show costs in the export?', why: 'Decides whether the file gets one more column', options: [{ label: 'Show them', description: 'One more column' }, { label: 'Leave them out' }] } };
  const r = rec([brief(), accept(), Q1(), ESC()], { askMe });
  const g = questionGroups(r, O)[0];
  assert.deepEqual([g.rows[0].text, g.rows[0].sub], ['Show costs in the export?', 'Decides whether the file gets one more column']);
  // The answer page asks with my clone's answers, and the one I pick is what goes back
  const shown = askingMe(r).map((q) => asMine(q, r.self));
  assert.deepEqual(partsOf(shown)[0].options.map((x) => x.label), ['Show them', 'Leave them out']);
  assert.deepEqual(answersOf(shown, 'o1'), [{ question_id: 'q1', picks: ['Leave them out'] }]);
  // Answered on its own (not escalated, its own call): listed under "Your clone answered", marked as its guess
  const own = rec([brief(), accept(), Q1(), ev(ME, at(9, 25), { type: 'ask.answer', by: 'clone', question_id: 'q1', text: 'Leave them out.', tentative: true })]);
  const o2 = questionGroups(own, O)[0];
  assert.deepEqual([o2.title, o2.rows[0].sub, o2.rows[0].tag], ['Your clone answered', 'Leave them out.', 'Your clone’s best guess for now. You confirm it at review']);
  // Answered straight from the brief (with where): nothing for me to look at
  const sure = rec([brief(), accept(), Q1(), ev(ME, at(9, 25), { type: 'ask.answer', by: 'clone', question_id: 'q1', text: 'Leave them out.', sources: [{ name: 'Brief', part: 'Want' }] })]);
  assert.deepEqual(questionGroups(sure, O), []);
});

test('2026-12-19: readAskMe keeps only questions in plain words with 2 to 4 answers', () => {
  const x = readAskMe({ q1: { text: 'Which?', options: [{ label: 'A' }, { label: 'B', description: 'b' }, { label: '' }] }, q2: { text: 'One?', options: [{ label: 'A' }] }, q3: { options: [{ label: 'A' }, { label: 'B' }] } });
  assert.deepEqual(x, { q1: { text: 'Which?', options: [{ label: 'A' }, { label: 'B', description: 'b' }] } });
});

test('the other side\'s clone asks and my clone cannot answer: turns orange to go and reply; what is written when answered or found; ones answered only from what is in the brief do not bother me', () => {
  const plain = rec([brief(), accept(), Q1()]);
  assert.equal(waitingMe(plain).length, 0);
  assert.deepEqual(questionGroups(plain, O), []);
  const r = rec([brief(), accept(), Q1(), ESC()]);
  const row = line(r)!;
  assert.deepEqual([row.line3, row.button, row.urgent], ['Li Qin’s clone asked a question', 'Reply', true]);
  assert.deepEqual(questionGroups(r, O)[0], { title: 'For you to decide', count: '1', waiting: true, rows: [{ question_id: 'q1', text: 'Should the export include costs?', sub: 'Asked by Li Qin’s clone. Yours couldn’t answer', tone: 'warm' }] });
  // Looking in the project: no more nudging, but the card can still be answered myself
  const look = rec(r.events, { look: { q1: 'looking' } });
  assert.deepEqual([line(look)!.urgent, line(look)!.line3, askingMe(look).length], [false, 'Your clone is checking the project', 1]);
  assert.deepEqual([questionGroups(look, O)[0].rows[0].sub, questionGroups(look, O)[0].rows[0].spin], ['Your clone is checking the project', true]);
  const human = rec([...r.events, ev(ME, at(9, 25), { type: 'ask.answer', question_id: 'q1', text: 'Include' })]);
  assert.deepEqual([questionGroups(human, O)[0].title, questionGroups(human, O)[0].rows[0].sub, questionGroups(human, O)[0].rows[0].tag], ['You decided', 'Include', undefined]);
  const clone = rec([...r.events, ev(ME, at(9, 25), { type: 'ask.answer', by: 'clone', question_id: 'q1', text: 'Leave out.', sources: [{ name: 'Project', part: 'Everywhere else on the usage page only shows amounts.' }] })]);
  const g = questionGroups(clone, O)[0];
  assert.deepEqual([g.title, g.rows[0].sub, g.rows[0].tag], ['Your clone answered', 'Leave out. Found in the project: Everywhere else on the usage page only shows amounts.', 'Your clone’s best guess for now. You confirm it at review']);
});

test('answer card: questions turn into what that card wants, the string handed back turns into what was picked (commas inside options do not confuse it)', () => {
  const qs = [
    { question_id: 'a', text: 'Which ones', options: [{ label: 'CSV, with header' }, { label: 'PDF' }, { label: 'JSON' }], multi: true },
    { question_id: 'b', text: 'Which day', options: [{ label: 'Friday', description: 'In time' }] },
  ];
  const parts = partsOf(qs);
  assert.deepEqual([parts[0].multi, parts[0].options[1], parts[1].options[0]], [true, { id: 'o1', label: 'PDF' }, { id: 'o0', label: 'Friday', description: 'In time' }]);
  const got = answersOf(qs, `parts:${JSON.stringify(['o0,o2', 'text:Next week'])}`);
  assert.deepEqual(got, [{ question_id: 'a', picks: ['CSV, with header', 'JSON'] }, { question_id: 'b', picks: [], text: 'Next week' }]);
  assert.deepEqual(got.map(answerText), ['CSV, with header; JSON', 'Next week']);
  assert.deepEqual(answersOf([qs[1]], 'o0'), [{ question_id: 'b', picks: ['Friday'] }]);
  assert.deepEqual(answersOf([qs[1]], 'text:My own'), [{ question_id: 'b', picks: [], text: 'My own' }]);
});

test('first block: arrived, not accepted (said something, said nothing), stopped, cancelled, delivered and checked', () => {
  const top = (e: AskEvent[], self: AskRec['self'] = {}) => topOf(rec(e, self), O)!;
  assert.deepEqual(top([brief()]), { tone: 'plain', title: 'Sent. Waiting for Li Qin', body: ['Work starts when Li Qin accepts.'] });
  assert.deepEqual(top([brief()], { swapped_from: { ask_id: 'x', peer: WANG } }).body, ['Work starts when Li Qin accepts.', 'Li Qin can’t see that you asked Xiao Wang first.']);
  const dec = (reason?: string) => [brief(), ev(LI, at(9, 5), { type: 'ask.decline', ...(reason ? { reason } : {}) })];
  assert.deepEqual(top(dec('Fully booked')), { tone: 'warm', title: 'Li Qin didn’t accept this task', body: ['Li Qin said: “Fully booked”'] });
  assert.deepEqual(top(dec()).body, ['Li Qin didn’t say why.']);
  assert.deepEqual(top([brief(), ev(ME, at(9, 5), { type: 'ask.cancel' })]), { tone: 'plain', title: 'You canceled this task', body: ['Li Qin will see that you canceled it.'] });
  assert.deepEqual(topOf(rec([brief(), accept()]), O), { tone: 'plain', title: 'Li Qin is on it', body: ['0 done, 2 to go'], progress: { done: 0, total: 2 } });
  const del = [brief(), accept(), ev(LI, at(9, 40), { type: 'ask.deliver', items: [{ item_id: 'it_1', result: 'done' }, { item_id: 'it_2', result: 'unsure', how_verified: 'Not tried on iPad' }] })];
  const checked = { check: { at: at(9, 41), items: [{ item_id: 'it_1', verdict: 'ok' }, { item_id: 'it_2', verdict: 'doubt', note: 'Li Qin did not try it on iPad' }] } };
  assert.deepEqual(top(del, checked), { tone: 'warm', title: 'Li Qin delivered. Take a look', body: ['Your clone checked each item: 1 done, 1 not sure yet.'] });
  const rows = itemRows(rec(del, checked), O);
  assert.deepEqual(rows.map((x) => [x.mark, x.note, x.open]), [['done', undefined, true], ['ask', 'Not sure yet: Li Qin did not try it on iPad', true]]);
  assert.equal(itemsHead(rec(del, checked), O), '1/2 done');
});

const DEL = (ms: number, id: string, items: object[] = [{ item_id: 'it_1', result: 'done' }, { item_id: 'it_2', result: 'done' }]) => ev(LI, ms, { type: 'ask.deliver', items }, id);

test('the three comparison results: ok ticks, doubt orange question mark, missing not done; an unrecognised one also does not tick (return item 1)', () => {
  const r = (verdict: string) => rec([brief(), accept(), DEL(at(9, 40), 'm_d1')], { check: { at: at(9, 41), items: [{ item_id: 'it_1', verdict: 'ok' }, { item_id: 'it_2', verdict, note: 'Date missing' }] } });
  assert.deepEqual(itemRows(r('missing'), O).map((x) => [x.mark, x.note]), [['done', undefined], ['no', 'Not done: Date missing']]);
  assert.equal(itemRows(r('doubt'), O)[1].mark, 'ask');
  assert.equal(itemRows(r('from-the-future'), O)[1].mark, 'ask');
  assert.equal(itemsHead(r('missing'), O), '1/2 done', 'he said it was done, the check said not done: does not count as done');
  assert.match(checkLine(r('missing'), O)!, /1 done, 1 not done/);
});

test('second delivery not yet fully checked: the previous check is not used to say "checked item by item"; with a delivery id the id decides (return item 2)', () => {
  const evs = [brief(), accept(), DEL(at(9, 20), 'm_d1'), ev(ME, at(9, 25), { type: 'ask.review', outcome: 'reject', items: [{ item_id: 'it_2', verdict: 'not_done' }] }), DEL(at(9, 40), 'm_d2')];
  const check = (x: Partial<NonNullable<AskSelf['check']>>) => rec(evs, { check: { at: at(9, 21), items: [{ item_id: 'it_1', verdict: 'ok' }, { item_id: 'it_2', verdict: 'missing' }], ...x } });
  assert.equal(checkLine(check({}), O), undefined, 'one earlier than this delivery counts as not checked');
  assert.deepEqual(topOf(check({}), O)!.body, []);
  assert.equal(itemRows(check({}), O)[1].mark, 'done', 'not checked: written as in this delivery he made');
  assert.equal(checkLine(check({ at: at(9, 50), delivery_event_id: 'm_d1' }), O), undefined, 'the id matches the previous one: no matter how late it arrives it does not count');
  assert.ok(checkLine(check({ at: at(9, 39), delivery_event_id: 'm_d2' }), O), 'the id matches: even a bit earlier in time counts');
  assert.ok(checkLine(check({ at: at(9, 41) }), O));
});

test('acceptance block: shown while waiting for my acceptance; also kept after asking him to check properly, sending back, or accepting; not shown if never accepted. A sent-back item no longer gets a green tick until he reports done again', () => {
  const d = [brief(), accept(), ev(LI, at(9, 15), { type: 'ask.progress', item_states: { it_1: 'done', it_2: 'done' } }), DEL(at(9, 20), 'm_d1')];
  const rv = (outcome: string) => [...d, ev(ME, at(9, 25), { type: 'ask.review', outcome, items: [{ item_id: 'it_1', verdict: 'ok' }, { item_id: 'it_2', verdict: outcome === 'reject' ? 'not_done' : outcome === 'accept' ? 'ok' : 'need_proof', note: 'Date missing' }] })];
  assert.deepEqual([[brief(), accept()], d, rv('needs_evidence'), rv('reject'), rv('accept')].map((e) => reviewing(rec(e).f)), [false, true, true, true, true]);
  assert.deepEqual(itemRows(rec(rv('reject')), O).map((x) => [x.mark, x.note]), [['done', undefined], ['no', 'Not done: Date missing']]);
  assert.equal(itemRows(rec(rv('needs_evidence')), O)[1].mark, 'ask');
  assert.equal(itemsHead(rec(rv('reject')), O), 'Li Qin is on it · 1/2 done');
  assert.equal(itemRows(rec([...rv('reject'), ev(LI, at(9, 50), { type: 'ask.progress', item_states: { it_2: 'done' } })]), O)[1].mark, 'done');
});

test('indecent text is covered first: only what the other side wrote; when he changes requirements and brings my list, what I wrote is not his; ones opened to look are no longer covered (CC-440)', () => {
  const bad = (x: string) => x.includes('bad');
  const r = rec([ev(ME, at(9, 0), { type: 'ask.brief', ...B, items: [{ item_id: 'it_1', text: 'my bad word', level: 'must' }] }, 'm_brief'), ev(LI, at(9, 5), { type: 'ask.revise', items: [{ item_id: 'it_1', text: 'my bad word', level: 'must' }, { item_id: 'it_2', text: 'his bad word', level: 'must' }], changes: [{ item_id: 'it_2', from: null, to: 'his bad word' }] })]);
  assert.deepEqual(coveredWords(r, bad), ['his bad word']);
  assert.ok(versionLine(r, O)!.text.includes('his bad word'), 'ones written inside a sentence are found too');
  assert.deepEqual(coveredWords(r, (x) => bad(x) && x !== 'his bad word'), []);
  const said = (x: object) => [{ dir: 'in' as const, text: 'bad talk in chat', masked: true, revealed: false, ...x }];
  assert.deepEqual(coveredWords(undefined, bad, said({})), ['bad talk in chat']);
  assert.deepEqual([coveredWords(undefined, bad, said({ revealed: true })), coveredWords(undefined, bad, said({ dir: 'out' }))], [[], []]);
});

test('the computer says it cannot do it or did not do it: write its own words as is; if it gave none write "could not read"; if an update is needed write that', () => {
  const l = (outcome: string, card_text?: string) => troubleLine({ outcome: outcome as 'failed', at: 1, ...(card_text ? { card_text } : {}) }, O);
  // Quota used up while looking: it looked and stopped, and does not say "will keep reading then"
  const quota = (x: object) => troubleLine({ outcome: 'quota', at: 1, ...x }, O, true);
  assert.equal(quota({ card_text: 'Quota used up, back at 21:00' }), 'Quota used up, back at 21:00');
  assert.ok(![quota({}), quota({ resets_at: new Date(NOW + 3_600_000).toISOString() })].join().includes('Resumes'));
  assert.deepEqual([l('refused', 'Li Qin just changed the requirements, take another look'), l('failed', 'File cannot be read'), l('failed'), l('unsupported', 'x')], ['Li Qin just changed the requirements, take another look', 'File cannot be read', 'That didn’t work. Tap to try again', 'Update OpenPeas on your computer first']);
});

test('list: before work starts it is numbers, in progress it is ticks and empty circles and cannot be tapped; the UI has no "evidence", "not tested" or "can\'t tell"', () => {
  const a = rec([brief()]);
  assert.deepEqual([itemRows(a, O).map((x) => x.mark), itemsHead(a, O), itemRows(a, O)[1].nice], [['num', 'num'], '2 items', true]);
  const b = rec([brief(), accept(), ev(LI, at(9, 30), { type: 'ask.progress', item_states: { it_1: 'done' } })]);
  assert.deepEqual([itemRows(b, O).map((x) => x.mark), itemsHead(b, O), topOf(b, O)!.progress], [['done', 'todo'], '2 items', { done: 1, total: 2 }], 'how many are done is written in the top block');
  assert.equal(itemRows(b, O)[1].open, undefined);
  // zh-ok: the banned-words rule is about the Chinese wording, so it is checked on the zh-CN language file
  const said = JSON.stringify(JSON.parse(readFileSync(join(LOC, 'zh-CN.json'), 'utf8')).ask);
  for (const bad of ['证据', '没验', '看不出', '你的 AI', '等了', '推荐']) assert.ok(!said.includes(bad), bad); // zh-ok
});

const REV = (from = ME, extra: Record<string, unknown> = {}) => ev(from, at(9, 30), { type: 'ask.revise', items: [{ ...B.items[0] }, { item_id: 'it_2', text: 'Keep old data 90 days', level: 'nice' }, { item_id: 'it_3', text: 'Add a cost column', level: 'must' }], changes: [{ item_id: 'it_2', from: 'Keep old data 30 days', to: 'Keep old data 90 days' }, { item_id: 'it_3', from: null, to: 'Add a cost column' }], ...extra }, 'm_rev');

test('changed versions: only when the other side changed it and I have not seen it is there a line under the first block; the full brief marks what changed; version 1 is not marked; the copied text is plain text', () => {
  const r = rec([brief(), accept(), REV(LI, { source_msg_id: 'm_said' })]);
  assert.deepEqual(versionLine(r, O), { n: 2, text: 'Version 2 · Li Qin changed: Keep old data 30 days → Keep old data 90 days, 2 changes in all' });
  assert.equal(versionLine({ ...r, self: { seen_version: 2 } }, O), null);
  assert.equal(versionLine(rec([brief(), accept(), REV(ME)]), O), null, 'a change by myself does not show');
  // Only a field other than the list was changed: write which sentence was added, not just the field name ("changed: decided, don't change" reads as unchanged)
  const told = rec([brief(), accept(), ev(LI, at(9, 30), { type: 'ask.revise', changes: [], fixed: [...(((B as Record<string, unknown>).fixed as string[]) ?? []), 'Still put it at the bottom'] }, 'm_told')]);
  assert.equal(versionLine(told, O)!.text, 'Version 2 · Li Qin changed: added “Still put it at the bottom”');
  assert.equal(versionLine(rec([brief(), accept()]), O), null);
  const [v1, v2] = r.f.versions;
  const x = { b: { ...r.f.fields, items: v2.items }, name: 'Li Qin', how: 'sent' as const, v: v2, prev: v1, said: 'Keep it 90 days', byMe: false };
  const f = fullView(x, O);
  assert.deepEqual(f.banner, { title: 'Version 2: 2 changed · Today 09:30', by: 'Changed from what Li Qin said:', said: '“Keep it 90 days”' });
  const items = f.sections.find((s) => s.key === 'items')!;
  assert.deepEqual(items.lines.map((l) => l.note), [undefined, 'Changed in version 2. Before: “Keep old data 30 days”', 'Added in version 2']);
  assert.deepEqual(f.sections.map((s) => s.title), ['Who and when', 'What’s needed', 'Watch out for', 'Done when', 'Already decided', 'What you decided']);
  assert.equal(f.sections[0].lines[0].text, 'For Li Qin · Est. half a day · Due Friday · You decide');
  const first = fullView({ ...x, b: { ...v1.fields, ...B, items: v1.items }, v: v1, prev: undefined }, O);
  assert.equal(first.banner, null);
  assert.ok(first.sections.every((s) => s.lines.every((l) => !l.note)));
  // the taking side sees the same page
  const theirs = fullView({ ...x, how: 'taken' }, O);
  assert.ok(theirs.sections[0].lines[0].text.startsWith('From Li Qin') && theirs.sections[0].lines[0].text.endsWith('Li Qin decides'));
  assert.ok(theirs.sections.some((s) => s.title === 'What Li Qin decided'));
  const t = fullText('Task name', 'Bramble', f, O);
  assert.ok(t.startsWith('Task name\nBramble\n\nWho and when:') && t.includes('2. Keep old data 90 days (nice to have)') && t.includes('- Filename stays') && !t.includes('Version 2'));
});

test('all exchanges: one by one by time, three kinds distinguishable; Q&A merged into one; a sentence that changed the requirements says which version it was recorded in; everything the other side said can be long-pressed to report', () => {
  const msg = (id: string, dir: 'in' | 'out', text: string, ms: number) => ({ msg_id: id, dir, text, server_ms: ms, created_ms: ms, by: 'human' as const });
  const r = rec([
    brief(),
    ev(LI, at(9, 3), { type: 'ask.ack', by: 'clone', restated: 'Get the button fixed' }, 'm_ack'),
    accept(),
    Q1(),
    ESC(),
    ev(ME, at(9, 25), { type: 'ask.answer', by: 'clone', question_id: 'q1', text: 'Leave out', sources: [{ name: 'Project' }] }),
    REV(LI, { source_msg_id: 'm_said' }),
    ev(LI, at(9, 35), { type: 'ask.progress', item_states: { it_1: 'done' } }),
  ]);
  r.self.restate = { event_id: 'm_ack', verdict: 'match', at: 1 };
  const rows = logRows(r, [msg('m_said', 'in', 'Keep it 90 days', at(9, 29)), msg('m_2nd', 'out', 'OK', at(21, 0, 8))], O);
  assert.deepEqual(rows.map((x) => [x.kind, x.who, x.text]), [
    ['human', 'You said', '“OK”'],
    ['step', 'Step', 'You sent it to Li Qin, version 1'],
    ['clone', "Li Qin's clone", 'Got it. As I understand it: Get the button fixed'],
    ['step', 'Step', 'Li Qin accepted and started'],
    ['clone', 'Li Qin’s clone asked', 'Should the export include costs?'],
    ['human', 'Li Qin said', '“Keep it 90 days”'],
    ['step', 'Step', '1/3 done'],
  ]);
  assert.deepEqual([rows[2].sub, rows[4].sub, rows[4].tag, rows[5].sub], ['Your clone checked: it matches the brief.', 'Your clone answered: Leave out', 'Your clone’s best guess for now. You confirm it at review', 'Added to version 2']);
  // "Checked: matches the brief" needs a basis (return item 3): written only when the computer says this restatement matches
  const ack = (restate?: AskSelf['restate']) => logRows({ ...r, self: restate ? { restate } : {} }, [], O).find((x) => x.key === 'm_ack')!.sub;
  assert.deepEqual([ack(), ack({ event_id: 'm_ack', verdict: 'mismatch', at: 1 }), ack({ event_id: 'm_old', verdict: 'match', at: 1 })], [undefined, undefined, undefined]);
  assert.deepEqual(rows.map((x) => x.theirs?.msg_id !== undefined), [false, false, true, false, true, true, false]);
  assert.equal(rows[5].theirs!.text, 'Keep it 90 days');
  assert.deepEqual(byDays(rows, O).map((d) => [d.title, d.rows.length]), [['Yesterday', 1], ['Today', 6]]);
});

test('look once more before sending: all match, some differ, revising, revised, switching person; what is written under which entry, which small button', () => {
  const base: Draft = { ...newDraft({ draft_id: 'dr_1', to: LI, said: 'The button is gone, please fix it', now: NOW }), stage: 'ready', brief: B, answered: 3 };
  assert.deepEqual(draftTop(base, O), { tone: 'warm', title: 'It’s written up. Take a look before you send it', body: 'Based on what you said and your 3 answers. Your clone added nothing.' });
  const bad: Draft = { ...base, mismatches: [{ item_id: 'it_1', kind: 'made_required', text: 'x' }, { item_id: 'it_2', kind: 'invented', text: 'x' }, { kind: 'missing_limit', text: '你说过「只管 iPad」，这里漏了' }] }; // zh-ok
  assert.equal(draftTop(bad, O).title, 'It’s written up, but 3 things differ from what you said');
  const nt = draftNotes(bad, O);
  assert.deepEqual(nt.items.it_1, [{ warm: true, text: 'You said nice to have. This says must', fix: { index: 0, label: 'Use my words' } }]);
  assert.deepEqual(nt.items.it_2, [{ warm: true, text: 'You didn’t say this. Your clone added it', fix: { index: 1, label: 'Remove' } }]);
  assert.deepEqual(nt.rest, [{ warm: true, text: '你说过「只管 iPad」，这里漏了', fix: { index: 2, label: 'Use my words' } }]); // zh-ok: the quote marks are how the desktop app quotes what you said; the fix is parsed from them
  assert.deepEqual(draftNotes({ ...bad, fixed: [0] }, O).items.it_1, [{ warm: false, text: 'Back to what you said' }]);
  const doing = draftTop({ ...base, stage: 'revising', edit: { said: 'Change it to next Friday' } }, O);
  assert.deepEqual([doing.title, doing.spin, doing.body], ['Your clone is making the change', true, 'You said:\n“Change it to next Friday”']);
  const done: Draft = { ...base, edit: { said: 'x' }, changes: [{ field: 'due_at', from: new Date(2026, 11, 10, 18).toISOString(), to: FRI }, { item_id: 'it_1', from: 'Old one', to: 'Button is visible' }] };
  assert.deepEqual([draftTop(done, O).title, draftTop(done, O).body], ['Changed. Take a look before you send it', '2 changes based on what you just said. Nothing else changed.']);
  assert.equal(draftNotes(done, O).fields.due_at[0].text, 'Just changed. Before: “Due tomorrow”');
  assert.equal(draftNotes(done, O).items.it_1[0].text, 'Just changed. Before: “Old one”');
  assert.deepEqual(draftTop({ ...base, to: WANG, swap: { ask_id: 'ask_1', peer: LI, revised: false } }, O), { tone: 'warm', title: 'Now for Xiao Wang. Take a look before you send it', body: 'Same brief you gave Li Qin, word for word.' });
});

test('after revising: unhandled ones are still marked, the top says how many remain; ones changed again elsewhere say what they became; when nothing needs changing say so (return items 6, 7, 8)', () => {
  const base: Draft = { ...newDraft({ draft_id: 'dr_1', to: LI, said: 'x', now: NOW }), stage: 'ready', brief: B };
  const d: Draft = { ...base, edit: { said: 'x' }, changes: [{ item_id: 'it_1', from: 'Old one', to: 'Button is visible' }], mismatches: [{ item_id: 'it_2', kind: 'invented', text: 'x' }, { item_id: 'it_1', kind: 'made_required', text: 'x' }], fixed: [1] };
  assert.equal(draftTop(d, O).body, '1 change based on what you just said. Nothing else changed.\n1 thing still differs from what you said.');
  assert.deepEqual(draftNotes(d, O).items.it_2, [{ warm: true, text: 'You didn’t say this. Your clone added it', fix: { index: 0, label: 'Remove' } }]);
  assert.equal(draftTop({ ...base, mismatches: d.mismatches, fixed: [0, 1] }, O).title, 'It’s written up. Take a look before you send it', 'once all are handled it no longer says how many');
  const c: Draft = { ...base, revise_of: { ask_id: 'ask_1', version: 2 }, changes: [], clash: [{ item_id: 'it_2', now: 'Keep old data 90 days' }, { item_id: 'it_9', now: null }, { field: 'due_at', now: FRI, by_me: true }] };
  assert.equal(draftTop(c, O).title, 'Li Qin just changed the same part. Take a look before sending');
  assert.equal(draftNotes(c, O).items.it_2[0].text, 'Li Qin just changed it to “Keep old data 90 days”');
  assert.deepEqual(draftNotes(c, O).rest.map((x) => x.text), ['Li Qin just removed this', 'Due date: You just changed it elsewhere to “Due Friday”']);
  assert.deepEqual([draftTop({ ...base, changes: [] }, O, true).title, draftTop({ ...base, changes: [] }, O, true).tone], ['Nothing to change', 'plain']);
  // Not dispatched to the computer: do not write "revising"
  // Set up by the computer from reading the chat, with no sentence I said: do not show empty quotes, and do not say "as you just said"
  const said0: Draft = { ...base, revise_of: { ask_id: 'ask_1', version: 1 }, edit: { said: '' }, changes: [{ item_id: 'it_1', from: 'Old one', to: 'Button is visible' }] };
  assert.deepEqual([draftTop({ ...said0, stage: 'revising' }, O).body, draftTop(said0, O).body], ['', '1 change. Nothing else changed.']);
  const job = { id: 'x', payload: { type: 'ask.run' }, at: 1, sent: false, tries: 0 };
  assert.deepEqual([draftRow({ ...base, stage: 'writing', job }, O)!.line3, draftTop({ ...base, stage: 'revising', edit: { said: 'x' }, job }, O).title], ['Computer asleep. Continues when it wakes', 'Your computer is asleep. The change continues when it wakes']);
});

test('the small text under that sentence: recorded in which version, changed at the same time, not recorded, unsure so ask, could not read, computer asleep', () => {
  const m = (dir: 'in' | 'out', id = 'm_said', ctx: object | undefined = { ask_id: 'ask_1' }) => ({ msg_id: id, dir, by: 'human' as const, type: 'chat.say', state: 'sent' as const, peer: LI, text: 'x', context: ctx as { ask_id: string } });
  const r = rec([brief(), accept(), REV(ME, { source_msg_id: 'm_said' })]);
  const mine = saidNote(m('out'), { asks: [r] }, O)!;
  assert.deepEqual([mine.text, mine.act, mine.version, mine.event_id], ['Sent · Added to version 2', 'menu', 2, 'm_rev']);
  assert.equal(saidNote(m('out', 'm_said', {}), { asks: [r] }, O)!.text, 'Sent · Added to “iPad export button”, version 2');
  const theirs = saidNote(m('in'), { asks: [rec([brief(), accept(), REV(LI, { source_msg_id: 'm_said' })])] }, O)!;
  assert.deepEqual([theirs.text, theirs.act], ['Added to version 2', 'full']);
  const undone = rec([...r.events, ev(ME, at(9, 31), { type: 'ask.revise', undo_of: 'm_rev', items: B.items, changes: [] })]);
  assert.equal(saidNote(m('out'), { asks: [undone] }, O)!.text, 'Not added to the brief');
  const w = rec([brief(), accept()]);
  const read = (x: Partial<SaidRead>, dir: 'in' | 'out' = 'out') => saidNote(m(dir), { asks: [w], read: { result: 'none', ask_id: 'ask_1', at: 1, ...x } as SaidRead }, O);
  assert.deepEqual([read({ result: 'unsure' })!.text, read({ result: 'unsure' })!.act], ['Is this a change to “iPad export button”?', 'ask']);
  assert.deepEqual([read({ result: 'failed' })!.text, read({ result: 'failed' })!.act], ['That didn’t work. Tap to try again', 'retry']);
  assert.equal(read({ result: 'outside' })!.text, 'This isn’t part of “iPad export button”, so nothing changed');
  assert.equal(read({ result: 'capped' }, 'in')!.text, 'Enough changes from Li Qin for today. Later ones aren’t added');
  assert.equal(read({}), null);
  assert.equal(saidNote(m('out'), { asks: [w] }, O), null);
  assert.equal(saidNote(m('out'), { asks: [w] }, { ...O, awake: () => false })!.text, 'Added to the brief when your computer wakes');
  assert.equal(saidNote(m('in'), { asks: [w] }, { ...O, awake: () => false }), null);
});

test('CC-213 said directly in the chat while the computer is off: only one matter in progress between the two also writes "will be recorded in the brief when the computer wakes"; two, none, finished, said before that matter, computer on: none write it', () => {
  const off = { ...O, awake: () => false };
  const m = { msg_id: 'm_x', dir: 'out' as const, by: 'human' as const, type: 'chat.say', state: 'sent' as const, peer: LI, text: 'Change old data to keep 7 days', server_ms: at(9, 20) };
  const w = rec([brief(), accept()]);
  const other: AskRec = { ...rec([brief(), accept()]), ask_id: 'ask_2' };
  assert.equal(saidNote(m, { asks: [w] }, off)!.text, 'Added to the brief when your computer wakes');
  assert.equal(saidNote(m, { asks: [w] }, off)!.ask_id, 'ask_1');
  assert.equal(saidNote(m, { asks: [w, other] }, off), null, 'two matters in progress are not read, so it cannot say it will be recorded');
  assert.equal(saidNote(m, { asks: [] }, off), null);
  assert.equal(saidNote(m, { asks: [rec([brief(), ev(ME, at(9, 5), { type: 'ask.cancel' })])] }, off), null);
  assert.equal(saidNote({ ...m, server_ms: at(8, 50) }, { asks: [w] }, off), null, 'said before that matter');
  assert.equal(saidNote(m, { asks: [w] }, O), null);
  assert.equal(saidNote({ ...m, dir: 'in' }, { asks: [w] }, off), null);
});

// zh-ok in this test and the next: the stop-state sentences are fixed Chinese phrases the desktop app writes; the phone recognises them for older computers
test('the matter I took has stopped: in the exchanges the one waiting is written as "you", not as the other side', () => {
  const p = (doing: string) => ev(ME, at(9, 20), { type: 'ask.progress', role: 'taker', text: '停下来了，在等本人拍板', doing, fixed: true }); // zh-ok
  const said = (doing: string) => {
    const r = rec([ev(LI, at(9, 0), { type: 'ask.brief', role: 'sender', ...B }, 'm_brief'), ev(ME, at(9, 10), { type: 'ask.accept', role: 'taker' }), p(doing)], {}, false);
    return logRows(r, [], O).at(-1)!.text;
  };
  assert.deepEqual(['waits', 'idle', 'stuck', 'ready'].map(said), ['On hold until you decide', 'On hold until you take a look', 'Stuck', 'Done. You look it over before delivering']);
});

test('CC-411 the other side stopped waiting for a decision or is stuck: the top box, the matter page and all exchanges can write it; keeps going or sent back by me then no longer writes it', () => {
  const p = (doing: string | undefined, text: string, m = 30) => ev(LI, at(9, m), { type: 'ask.progress', by: 'clone', text, ...(doing ? { doing } : {}) });
  const at1 = (...x: AskEvent[]) => rec([brief(), accept(), ...x]);
  const w = at1(p('waits', '停下来了，在等本人拍板')); // zh-ok
  assert.equal(line(w)!.line3, 'On hold until Li Qin decides');
  assert.equal(line(w)!.urgent, false, 'nothing for me to do, does not turn orange');
  assert.deepEqual([topOf(w, O)!.title, topOf(w, O)!.tone], ['On hold until Li Qin decides', 'plain']);
  assert.ok(logRows(w, [], O).some((x) => x.text === 'On hold until Li Qin decides'));
  assert.equal(line(at1(p('idle', '停下来了，在等本人看一眼')))!.line3, 'On hold until Li Qin takes a look'); // zh-ok
  assert.equal(line(at1(p('ready', '做完了，本人看过就交')))!.line3, 'Done. Li Qin looks it over before delivering'); // zh-ok
  const stuck = at1(p('stuck', 'Stuck: login page will not open'));
  assert.deepEqual([line(stuck)!.line3, topOf(stuck, O)!.body], ['Stuck on Li Qin’s side', ['“Stuck: login page will not open”']]);
  // Older computers carry no doing: recognise those two original sentences
  assert.equal(stoppedLine(at1(p(undefined, '停下来了，在等本人拍板')), O), 'On hold until Li Qin decides'); // zh-ok
  // Working again
  const on = at1(p('waits', '停下来了，在等本人拍板'), p('working', '在做', 40)); // zh-ok
  assert.deepEqual([line(on)!.line3, topOf(on, O)!.title, stoppedLine(on, O)], ['Li Qin is on it', 'Li Qin is on it', undefined]);
  // Delivered, and I sent it back and he has not reported again
  const back = at1(p('waits', '停下来了，在等本人拍板'), ev(LI, at(9, 41), { type: 'ask.deliver', items: [] }), ev(ME, at(9, 45), { type: 'ask.review', outcome: 'reject', items: [{ item_id: 'it_1', verdict: 'not_done' }] })); // zh-ok
  assert.equal(stoppedLine(back, O), undefined);
  // I am the one who took it: do not write
  assert.equal(stoppedLine(rec([ev(LI, at(9, 0), { type: 'ask.brief', ...B }), ev(ME, at(9, 10), { type: 'ask.accept' }), ev(ME, at(9, 30), { type: 'ask.progress', text: '停下来了，在等本人拍板', doing: 'waits' })], {}, false), O), undefined); // zh-ok
});

// zh-ok in this test: "not verified" in the Chinese the desktop app writes is detected and rewritten, so those inputs stay Chinese
test('CC-352, CC-235 "how it was verified": if nothing written or only "not verified", write "don\'t know yet if it works"; otherwise as written, with "not verified" inside replaced by "not tried"; also does not appear on the list', () => {
  for (const x of [undefined, '', ' ', '没验', '没有验', '没验过', '没验。']) assert.equal(howChecked(x, tr), 'Not sure yet if it works', String(x)); // zh-ok
  assert.equal(howChecked('跑了单测，iPad 上没验', tr), '跑了单测，iPad 上没试'); // zh-ok
  assert.equal(howChecked('真机没验过', tr), '真机没试过'); // zh-ok
  assert.equal(howChecked('只在 iPhone 上看过，iPad 上没试。', tr), '只在 iPhone 上看过，iPad 上没试。'); // zh-ok
  const d = (how: string) => rec([brief(), accept(), ev(LI, at(9, 40), { type: 'ask.deliver', items: [{ item_id: 'it_1', result: 'unknown', where: 'a', how_verified: how }, { item_id: 'it_2', result: 'done', where: 'b', how_verified: 'Ran it' }] })]);
  assert.equal(itemRows(d('没验'), O)[0].note, 'Not sure yet'); // zh-ok
  assert.equal(itemRows(d('iPad 没验'), O)[0].note, 'Not sure yet: iPad 没试'); // zh-ok
  // Both sides' opened blocks change the text from here; none may show the original words directly
  const src = (f: string) => readFileSync(join(import.meta.dirname, '..', '..', 'screens', 'ask', f), 'utf8');
  for (const f of ['ReviewSheets.tsx', 'incomingView.ts']) {
    assert.match(src(f), /howChecked\(d\.how_verified, tr/, f);
    assert.equal((src(f).match(/how_verified/g) ?? []).length, 1, `${f} has another place using it directly`);
  }
});

test('CC-409 tasks opened from someone else\'s delegation: know which task it is and who delegated; ones I delegated out or not yet opened do not count', () => {
  const q = (pc: string, id: string) => `${pc}::${id}`;
  const a = (self: AskRec['self'], mine = false, peer = LI): AskRec => ({ ...rec([brief()], self, mine), peer });
  const m = entrustedTasks([a({ task_id: 't_1', pc: 'd_a' }), a({ task_id: 't_2', pc: 'd_a', take_pc: 'd_b' }, false, WANG), a({ task_id: 't_3', pc: 'd_a' }, true), a({ pc: 'd_a' })], O.nameOf, q);
  assert.deepEqual([...m], [['d_a::t_1', 'Li Qin'], ['d_b::t_2', 'Xiao Wang']]);
});

test('adding "not accepted" to the mainline: if he said a word it is his bubble with the matter name above; if not it is centred grey text', () => {
  const a = declineLines(rec([brief(), ev(LI, at(9, 5), { type: 'ask.decline', reason: 'Fully booked' }, 'm_dec')]), O)!;
  assert.deepEqual([a.msg.type, a.msg.dir, a.msg.text, a.msg.msg_id, a.source], ['chat.say', 'in', 'Fully booked', 'm_dec', 'iPad export button · Li Qin didn’t accept']);
  const b = declineLines(rec([brief(), ev(LI, at(9, 5), { type: 'ask.decline' })]), O)!;
  assert.deepEqual([b.msg.type, b.msg.text, b.source], ['x.note', 'Li Qin didn’t accept “iPad export button”', undefined]);
  assert.equal(declineLines(rec([brief()]), O), null);
  // The side I took: if I said something it is my bubble, if not there is still a grey line
  const mine = (body: object) => declineLines(rec([ev(LI, at(9, 0), { type: 'ask.brief', role: 'sender', ...B }), ev(ME, at(9, 5), { role: 'taker', ...body })], {}, false), O)!;
  assert.deepEqual([mine({ type: 'ask.decline', reason: 'Fully booked' }).msg.dir, mine({ type: 'ask.decline', reason: 'Fully booked' }).source], ['out', 'iPad export button · You declined']);
  assert.deepEqual([mine({ type: 'ask.decline' }).msg.type, mine({ type: 'ask.decline' }).msg.text], ['x.note', 'You didn’t accept “iPad export button”']);
  // What was said when stopping also comes in; stopping without saying anything is not added
  const stop = (note?: string) => declineLines(rec([brief(), accept(), ev(LI, at(9, 20), { type: 'ask.giveup', ...(note ? { note } : {}) }, 'm_up')]), O);
  assert.deepEqual([stop('Cannot go on')!.msg.text, stop('Cannot go on')!.msg.msg_id, stop('Cannot go on')!.msg.dir, stop('Cannot go on')!.source], ['Cannot go on', 'm_up', 'in', 'iPad export button · Li Qin stopped']);
  assert.equal(stop(), null);
  const up = declineLines(rec([ev(LI, at(9, 0), { type: 'ask.brief', role: 'sender', ...B }), ev(ME, at(9, 5), { role: 'taker', type: 'ask.accept' }), ev(ME, at(9, 6), { role: 'taker', type: 'ask.giveup', note: 'Sorry' })], {}, false), O)!;
  assert.deepEqual([up.msg.dir, up.source], ['out', 'iPad export button · You stopped']);
});

test('where it stopped writes only when it started', () => {
  assert.equal(sinceLine(rec([brief()]), O), 'Sent: Today 09:00');
  assert.equal(sinceLine(rec([brief(), accept()]), O), 'Started: Today 09:10');
  assert.equal(sinceLine(rec([brief(), ev(ME, at(9, 5), { type: 'ask.cancel' })]), O), undefined);
});

test('how much was spent: not written if nothing was spent; due-soon reminders are scheduled, rescheduled on a date change, withdrawn on delivery, not rescheduled once shown', () => {
  assert.equal(costLine(rec([brief()]), O), undefined);
  assert.equal(costLine(rec([brief()], { cost: { cost_usd: 0.42, at: 1 } }), O), 'Your clone spent $0.42 on this (at API prices)');
  const r = rec([brief(), accept()]);
  const a = planDue({}, [r], NOW);
  assert.equal(a.set.length, 1);
  assert.equal(a.set[0].kind, 'day');
  const same = planDue(a.marks, [r], NOW);
  assert.deepEqual([same.marks, same.cancel], [a.marks, []]);
  const gone = planDue(a.marks, [rec([...r.events, ev(LI, at(9, 40), { type: 'ask.deliver', items: [] })])], NOW);
  assert.deepEqual([gone.cancel, gone.marks], [['ask_1'], {}]);
  const later = planDue(a.marks, [r], a.set[0].at + 1);
  assert.deepEqual([later.fired.length, later.set.length, later.cancel], [1, 0, []]);
});

test('the keys and the blanks to fill in are the same across the six languages for this group', () => {
  const holes = (s: string) => [...new Set(s.match(/\{\{\w+\}\}/g) ?? [])].sort().join();
  // Added in M3b: the taking side's text is one level down (ask.in....), flattened and compared together
  const flat = (o: Record<string, unknown>, pre = ''): Record<string, string> =>
    Object.fromEntries(Object.entries(o).flatMap(([k, v]) => (v && typeof v === 'object' ? Object.entries(flat(v as Record<string, unknown>, `${pre}${k}.`)) : [[`${pre}${k}`, String(v)]])));
  const z = Object.fromEntries(Object.entries(flat(en.ask)).filter(([k]) => !k.endsWith('_one')));
  for (const f of readdirSync(LOC).filter((x) => x.endsWith('.json'))) {
    const d = flat(JSON.parse(readFileSync(join(LOC, f), 'utf8')).ask);
    // The singular sentence (_one) exists only in English, French and Spanish, compared along with the original sentence
    assert.deepEqual(Object.keys(d).filter((k) => !k.endsWith('_one')), Object.keys(z), f);
    for (const k of Object.keys(d)) if (!k.endsWith('_one')) assert.equal(holes(d[k]), holes(z[k]), `${f} ${k}`);
  }
});

test('what he said when sending back: his bubble, with "... · Li sent it back" above; ones with no words, ones that are just "decided", and ones I sent back are not added here (CC-319)', () => {
  const back = (note?: string, items: object[] = [{ item_id: 'it_1', verdict: 'not_done' }]) => ({ role: 'sender', type: 'ask.review', outcome: 'reject', items, ...(note ? { note } : {}) });
  const done = { role: 'taker', type: 'ask.deliver', by: 'human', summary: 'Done', items: [], decisions: [] };
  const head = [ev(LI, at(9, 0), { type: 'ask.brief', role: 'sender', ...B }), ev(ME, at(9, 5), { role: 'taker', type: 'ask.accept' }), ev(ME, at(9, 6), done)];
  const of = (xs: ReturnType<typeof ev>[]) => backLines(rec([...head, ...xs], {}, false), O).map((x) => [x.msg.dir, x.msg.text, x.source, x.msg.msg_id]);
  assert.deepEqual(of([ev(LI, at(9, 7), back('Wrong color'), 'm_b1'), ev(ME, at(9, 8), done), ev(LI, at(9, 9), back())]), [['in', 'Wrong color', `${B.title} · Li Qin sent it back`, 'm_b1']]);
  assert.deepEqual(of([ev(LI, at(9, 7), back('2 decided: button on the right', []))]), []);
  assert.deepEqual(backLines(rec([brief(), accept(), ev(LI, at(11, 6), done), ev(ME, at(11, 7), back('Wrong color'))]), O), []);
});
