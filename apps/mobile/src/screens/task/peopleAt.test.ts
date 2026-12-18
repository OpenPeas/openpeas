// Every fork of a leading @ in a sentence: a sentence has exactly one destination, what goes to the person is never also handed to Claude, and if unsure neither side gets it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { contactLike, fillAt, hasAt, inkedNow, isFile, nextMark, nudge, readAt, rosterOf, routeSay, type Mark, type Name } from './peopleAt.ts';

const LI: Name = { peer: 'a_li', name: '李琴' }; // zh-ok
const MING: Name = { peer: 'a_ming', name: '李琴明' }; // zh-ok
const WANG: Name = { peer: 'a_wang', name: '王宁' }; // zh-ok
const names = [LI, MING, WANG];
const go = (draft: string, o: Partial<Parameters<typeof routeSay>[1]> = {}) => routeSay(draft, { names, roster: 'ready', known: names, ...o });
const held = (why: string, name: string) => ({ to: 'held', why, name });
const person = (n: Name, text: string) => ({ to: 'person', peer: n.peer, name: n.name, text });

test('sent to the person: recognized when followed by a space, punctuation, a full-width ＠, a newline, preceded by whitespace, or pasted in; longer names are compared first', () => {
  assert.deepEqual(go('@李琴 排到哪了'), person(LI, '排到哪了')); // zh-ok
  assert.deepEqual(go('@李琴，排到哪了'), person(LI, '排到哪了')); // zh-ok
  assert.deepEqual(go('＠李琴：排到哪了'), person(LI, '排到哪了')); // zh-ok
  assert.deepEqual(go('  @李琴\n第一行\n第二行'), person(LI, '第一行\n第二行')); // zh-ok
  assert.deepEqual(go('@李琴明 在吗'), person(MING, '在吗')); // zh-ok
  assert.deepEqual(go('@李琴 @王宁 你们俩看看'), person(LI, '@王宁 你们俩看看'), 'only one person at a time'); // zh-ok
});

test('talk to Claude as usual: not at the start, the @ is a file, an unknown name, no one in the window', () => {
  for (const x of ['问问 @李琴 行不行', '@src/app.ts 看看', '@李琴.md 看看这个文件', '@李琴/笔记.md', '@李琴-草稿.txt', '@赵六 在吗', '照李琴说的改', '/compact', '']) assert.deepEqual(go(x), { to: 'claude' }, x); // zh-ok
  assert.deepEqual(go('@李琴 在吗', { names: [], known: [] }), { to: 'claude' }); // zh-ok
  // Showing the list and dropping the model follow too: these do not pop up and the model stays
  for (const x of ['@src/app.ts 看看', '@赵六 在吗', '问问 @李琴']) assert.equal(readAt(x, names).kind, 'none', x); // zh-ok
  assert.equal(readAt('@', []).kind, 'none', 'when there is no one in "People" the @ is just an ordinary character');
});

test('list: just typed @ lists everyone, typing a name narrows it; a fully written name counts as picked, and longer names are still listed', () => {
  assert.deepEqual(readAt('@', names), { kind: 'pick', list: names });
  assert.deepEqual(readAt('@李', names), { kind: 'pick', list: [LI, MING] }); // zh-ok
  const full = readAt('@李琴', names); // zh-ok
  assert.ok(full.kind === 'to' && full.peer === 'a_li' && full.text === '' && full.list.length === 1 && full.list[0].peer === 'a_ming');
  assert.deepEqual(readAt('@li', [{ peer: 'x', name: 'Li Qin' }]), { kind: 'pick', list: [{ peer: 'x', name: 'Li Qin' }] });
  assert.equal(fillAt('@李', '李琴'), '@李琴 '); // zh-ok
  assert.equal(fillAt('@李琴 写了一半', '李琴'), '@李琴 写了一半', 'what is written after is left alone'); // zh-ok
  assert.ok(hasAt(' ＠') && !hasAt('a@b'));
});

test('two people with the same name: not sent until one is picked; once picked it goes to the picked one', () => {
  const twin = [LI, { peer: 'a_li2', name: '李琴' }]; // zh-ok
  assert.deepEqual(go('@李琴 在吗', { names: twin }), { to: 'stop', why: 'pick' }); // zh-ok
  assert.equal(readAt('@李琴 在吗', twin).kind, 'pick'); // zh-ok
  assert.deepEqual(go('@李琴 在吗', { names: twin, mark: { picked: 'a_li2' } }), person(twin[1], '在吗')); // zh-ok
  assert.deepEqual(go('@李琴 在吗', { names: twin, mark: { picked: 'a_wang' } }), { to: 'stop', why: 'pick' }, 'the earlier pick is not either of these two'); // zh-ok
});

test('held: he is no longer in this window or the name was broken -- neither side gets it, pressing any number of times gives the same result while the text is unchanged, and it never leaks to Claude on a second press', () => {
  const aim: Mark = { aim: LI };
  const secret = '@李琴 那份报价别给他看'; // zh-ok
  for (let i = 0; i < 5; i++) assert.deepEqual(go(secret, { names: [WANG], mark: { ...aim, held: secret } }), held('gone', '李琴'), `press ${i + 1}`); // zh-ok
  // Not even a contact any more (deleted): still recognized as what the screen said was for him
  assert.deepEqual(go(secret, { names: [], known: [WANG], mark: aim }), held('gone', '李琴')); // zh-ok
  // The name was broken: he is in the list and the screen said it is for him
  for (const x of ['@李琴琴 别给他看', '@李 琴 别给他看', '@王宁宁 别给他看', '@随便 别给他看']) assert.deepEqual(go(x, { mark: aim }), held('unclear', '李琴'), x); // zh-ok
  // He was added back: send to him as the screen says
  assert.deepEqual(go(secret, { mark: { ...aim, held: secret } }), person(LI, '那份报价别给他看')); // zh-ok
  // Deleting the @ means talking to Claude; turning it into a file does too
  assert.deepEqual(go('李琴 在吗', { mark: aim }), { to: 'claude' }); // zh-ok
  assert.deepEqual(go('@src/app.ts 看看', { mark: aim }), { to: 'claude' }); // zh-ok
});

test('ones that look meant for a contact are also held and do not go straight to Claude: not added to this window, name not fully written, no space after; English names break on a word; ones that do not look so go as usual', () => {
  const only = { names: [WANG] };
  assert.deepEqual(go('@李琴 在吗', only), held('absent', '李琴')); // zh-ok
  assert.deepEqual(go('@李琴明天再说', { names: [LI], known: [LI] }), held('unclear', '李琴')); // zh-ok
  assert.deepEqual(go('@李 在吗', only), held('unclear', '李琴')); // zh-ok
  assert.deepEqual(go('@李琴琴，a/b 哪个好', only), held('unclear', '李琴'), 'a slash in the text after it does not make it a file'); // zh-ok
  const sam = { names: [], known: [{ peer: 's', name: 'Sam' }, { peer: 'z', name: 'Li Qin' }] };
  assert.deepEqual(go('@sam明天来', sam), held('unclear', 'Sam')); // zh-ok
  assert.deepEqual(go('@LiQin hi', sam), held('unclear', 'Li Qin'));
  for (const x of ['@sample 跑一下', '@Sam.json 看看', '@workspace 全看一遍', '@', '@ 李琴 在吗']) assert.deepEqual(go(x, sam), { to: 'claude' }, x); // zh-ok
  assert.ok(isFile('@李琴/笔记.md') && isFile('@a.ts，看看') && !isFile('@李琴.在吗') && !isFile('@李琴')); // zh-ok
  assert.equal(contactLike('问问李琴', names), null); // zh-ok
});

test('the same name now belongs to a different person: do not quietly switch to the newcomer, send only after tapping who it is', () => {
  const fresh: Name = { peer: 'a_new', name: '李琴' }; // zh-ok
  const mark = nextMark({ aim: LI }, '@李琴 在吗', readAt('@李琴 在吗', [fresh])); // zh-ok
  assert.deepEqual(mark, { aim: LI }, 'what is remembered is still the original one');
  assert.deepEqual(go('@李琴 在吗', { names: [fresh], mark }), held('other', '李琴')); // zh-ok
  assert.deepEqual(go('@李琴 在吗', { names: [fresh], mark: { aim: fresh, picked: 'a_new' } }), person(fresh, '在吗')); // zh-ok
});

test('leaving the page and coming back: what is remembered is kept with the draft, and even if he has been removed meanwhile it does not go to Claude', () => {
  const draft = '@李琴 那份报价别给他看'; // zh-ok
  let mark: Mark = {};
  for (const x of ['@', '@李', '@李琴', '@李琴 ', draft]) mark = nextMark(mark, x, readAt(x, names, mark.picked)); // zh-ok
  assert.deepEqual(mark, { aim: LI });
  const back = nextMark(JSON.parse(JSON.stringify(mark)), draft, readAt(draft, []));
  assert.deepEqual(go(draft, { names: [], mark: back }), held('gone', '李琴')); // zh-ok
  assert.deepEqual(nextMark({ aim: LI, picked: 'a_li', held: 'x' }, '改天再说', { kind: 'none' }), {}, 'deleting the @ forgets it'); // zh-ok
  assert.deepEqual(nextMark({ aim: LI }, '@李', readAt('@李', names)).aim, undefined, 're-picking a person'); // zh-ok
  const same: Mark = { aim: LI };
  assert.equal(nextMark(same, draft, readAt(draft, names)), same, 'unchanged stays as is, so it is not redrawn endlessly');
  // When the draft moves under a new id, move along with it
  const page = readFileSync(join(import.meta.dirname, 'TaskDetailScreen.tsx'), 'utf8');
  assert.match(page, /moveDraft\(draftWas\.current, draftKey\);\s*moveDraft\(markKey\(draftWas\.current\), markKey\(draftKey\)\);/);
  assert.match(readFileSync(join(import.meta.dirname, 'peopleWriter.tsx'), 'utf8'), /useDraft<Mark>\(markKey\(draftKey\)/);
});

test('only the name written, only half picked, task not opened yet: do not send yet, just say so', () => {
  assert.deepEqual(go('@李琴'), { to: 'stop', why: 'empty' }); // zh-ok
  assert.deepEqual(go('@李琴：'), { to: 'stop', why: 'empty' }); // zh-ok
  assert.deepEqual(go('@李琴', { files: true }), person(LI, ''), 'sending only an image is fine'); // zh-ok
  assert.deepEqual(go('@李'), { to: 'stop', why: 'pick' }); // zh-ok
  assert.deepEqual(go('@李琴 在吗', { opening: true }), { to: 'stop', why: 'opening' }); // zh-ok
});

test('App just opened, contacts not read yet: a leading @ is not sent for now; those with no contacts pass immediately; a failed read or a long wait also passes, so it never stays stuck', () => {
  const r = (o: Partial<Parameters<typeof rosterOf>[0]>) => rosterOf({ loaded: true, contacts: 2, book: 'ready', late: false, ...o });
  assert.deepEqual([r({}), r({ loaded: false, contacts: 0, book: 'none' }), r({ book: 'none' }), r({ book: 'reading' })], ['ready', 'wait', 'wait', 'wait']);
  assert.deepEqual([r({ contacts: 0, book: 'none' }), r({ contacts: 0, book: 'reading' }), r({ contacts: 0, book: 'failed' })], ['ready', 'ready', 'ready'], 'no contacts: an empty read means no waiting');
  assert.deepEqual([r({ book: 'failed' }), r({ loaded: false, contacts: 0, late: true }), r({ book: 'none', late: true })], ['broken', 'broken', 'broken']);
  const wait = { names: [], roster: 'wait' as const };
  assert.deepEqual(go('@李琴 在吗', { ...wait, known: null }), { to: 'stop', why: 'wait' }, 'not even contacts have been read'); // zh-ok
  assert.deepEqual(go('@随便谁 在吗', { ...wait, known: null }), { to: 'stop', why: 'wait' }); // zh-ok
  assert.deepEqual(go('@李琴 在吗', wait), { to: 'stop', why: 'wait' }); // zh-ok
  assert.deepEqual(go('@赵六 在吗', wait), { to: 'claude' }, 'contacts were read and this person is not among them'); // zh-ok
  for (const x of ['@src/app.ts 看看', '照常说一句']) assert.deepEqual(go(x, { ...wait, known: null }), { to: 'claude' }, x); // zh-ok
  // Failed to read
  const broken = { names: [], roster: 'broken' as const };
  assert.deepEqual(go('@李琴 在吗', { ...broken, known: [] }), { to: 'claude' }, 'not a single contact can be read: treat as ordinary text'); // zh-ok
  assert.deepEqual(go('@李琴 在吗', broken), held('unread', '李琴'), 'recognized as meant for a contact: held, with "Give to Claude" beside it, so it never deadlocks'); // zh-ok
  assert.deepEqual(go('@李琴 在吗', { names: [], known: [] }), { to: 'claude' }, 'a user with no contacts sees no change at all'); // zh-ok
});

test('do not switch the input box form while pinyin is being composed: switch only while the box is empty', () => {
  assert.equal(inkedNow(null, { empty: false, people: true }), true, 'on first open follow the list');
  assert.equal(inkedNow(false, { empty: false, people: true }), false, 'text half written when the list arrives: no switch');
  assert.equal(inkedNow(true, { empty: false, people: false }), true);
  assert.equal(inkedNow(false, { empty: true, people: true }), true);
  const w = readFileSync(join(import.meta.dirname, 'peopleWriter.tsx'), 'utf8');
  assert.match(w, /if \(!p\.inked\) return null;\n  if \(p\.at\.kind !== 'to' \|\| p\.held\) return <Text>\{draft\}<\/Text>;/, 'the same form whether or not a name is recognized');
});

test('the send path on the task page: fork first, and the branch for a person never reaches the places that hand things to Claude; it goes by the text in the box right now', () => {
  const page = readFileSync(join(import.meta.dirname, 'TaskDetailScreen.tsx'), 'utf8');
  assert.match(page, /const send = \(\) => \{\n    if \(!sendToPerson\(\)\) toClaude\(\);\n  \};/, 'forks on the very first line');
  // Handing to Claude happens in only two places: when it is not for a person; and after being held, an explicit tap on "Give to Claude"
  assert.equal([...page.matchAll(/(?<!const )\btoClaude\(\)/g)].length, 2);
  assert.match(page, /const giveClaude = \(\) => \{\n    if \(!draft \|\| readDraft\(draftKey, ''\) !== draft\) return;/, 'tapping "Give to Claude" repeatedly still hands over only once');
  assert.match(page, /<HeldLine p=\{at\} onClaude=\{giveClaude\} \/>/);
  assert.match(page, /if \(r\.to === 'held'\) \{[^}]*at\.hold\(latest\);\s*return true;/, 'when held the text stays in the box');
  const fn = page.slice(page.indexOf('const sendToPerson = '), page.indexOf('const send = () => {'));
  // A right column auto-opened on iPad does not count as looking: do not clear his unread
  assert.match(page, /looking: looking && front && !auto,/);
  assert.match(fn, /readDraft\(draftKey, ''\)/, 'on a double tap the second tap sees an empty box');
  assert.doesNotMatch(fn, /doSay|sync\.(say|run|answer)|queueSay|outbox|sendPicked|typedAnswer/, 'nowhere on this path is anything handed to the computer');
  assert.match(fn, /sayHere\(/);
  assert.ok(fn.indexOf("setDraft('')") < fn.indexOf('sayHere('), 'clear first and then send: no gap to tap again');
  // Images are not handed to the computer either
  assert.match(fn, /dropUpload\(f\.uri\)/);
  // The only send button goes through send
  assert.equal([...page.matchAll(/onPress=\{send\}/g)].length, 2);
});

test('nudge the text color by a tiny amount: the body color of both the light and dark sets really changes, differing only in the last digit, and nudging again changes it back; unrecognized ones are returned as is', () => {
  for (const c of ['#1D1C1A', '#F5F5F7']) {
    assert.notEqual(nudge(c).toLowerCase(), c.toLowerCase());
    assert.equal(nudge(c).slice(0, 6), c.slice(0, 6));
    assert.equal(nudge(nudge(c)).toLowerCase(), c.toLowerCase());
  }
  assert.equal(nudge('rgb(1,2,3)'), 'rgb(1,2,3)');
});

test('a name with the wrong letter case is still recognized as for whom; other words and file names still do not count', () => {
  const QIN: Name = { peer: 'a_qin', name: 'Qin Li' };
  const SAM: Name = { peer: 'a_sam', name: 'Sam' };
  const us = [QIN, SAM];
  const say = (x: string) => routeSay(x, { names: us, roster: 'ready', known: us });
  assert.deepEqual(say('@qin li how far along is it'), person(QIN, 'how far along is it'));
  assert.deepEqual(say('@QIN LI, hi'), person(QIN, 'hi'));
  assert.deepEqual(say('@sample this one'), { to: 'claude' });
  assert.deepEqual(say('@sam.md look'), { to: 'claude' });
  assert.deepEqual(routeSay('@sam hi', { names: [QIN], roster: 'ready', known: us }), held('absent', 'Sam'));
  assert.equal(fillAt('@qin li hello', 'Qin Li'), '@Qin Li hello');
});
