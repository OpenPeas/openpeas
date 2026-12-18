// Pictures the user sent are stored on the phone for 30 days and matched by each picture's own id. All data is fabricated, and file reading and writing is faked.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { matchPics, sentPics, stale, KEEP_DAYS, type PicIO, type SentPic } from './sentPics.ts';
import { outbox } from './outbox.ts';
import { placeOf, sendNowFor } from '../screens/task/queued.ts';
import type { DetailMessage } from './ledger.ts';

const T = Date.UTC(2026, 11, 8, 3, 0, 0);
const iso = (ms: number) => new Date(ms).toISOString();
const DAY = 24 * 3600_000;
const read = (p: string) => readFileSync(new URL(p, import.meta.url), 'utf8');

const pic = (id: string, x: Partial<SentPic>): SentPic => ({ id, task: 'pc::t', name: 'photo.jpg', mime: 'image/jpeg', at: T, ...x });
const fileMsg = (name: string, sentAt: number, size?: number): DetailMessage =>
  ({ who: 'you', via: 'phone', text: `I sent a file from my phone: .phone-inbox/${name} (image/jpeg, 300 KB). Look only.`, at: iso(sentAt + 4000), sent_at: iso(sentAt), file: { name: 'photo.jpg', mime: 'image/jpeg', ...(size !== undefined ? { size } : {}) } }) as DetailMessage;

test('SP-1 several in a row all called photo.jpg: matched individually by size and the time sent to the computer, one picture matches only one entry (before, they could not be told apart and all used the computer\'s blurry preview)', () => {
  const pics = [pic('a', { at: T, sentAt: T + 2000, size: 311_000 }), pic('b', { at: T + 1000, sentAt: T + 3000, size: 288_000 }), pic('c', { at: T + 2000, sentAt: T + 4000, size: 301_000 })];
  // When the computer saves a same-named file it appends " (2)" or " (3)", and the order pushed back may also be shuffled
  const m1 = fileMsg('photo (3).jpg', T + 4000, 301_000);
  const m2 = fileMsg('photo.jpg', T + 2000, 311_000);
  const m3 = fileMsg('photo (2).jpg', T + 3000, 288_000);
  const got = matchPics([m1, m2, m3], pics);
  assert.deepEqual(got.get(m1), [{ name: 'photo.jpg', id: 'c' }]);
  assert.deepEqual(got.get(m2), [{ name: 'photo.jpg', id: 'a' }]);
  assert.deepEqual(got.get(m3), [{ name: 'photo.jpg', id: 'b' }]);
});

test('SP-2 no match when they do not fit: different size, time too far apart, sent on the computer, different name; with no size (old computer) the closest in time', () => {
  const pics = [pic('a', { at: T, sentAt: T + 2000, size: 311_000 })];
  assert.equal(matchPics([fileMsg('photo.jpg', T + 2000, 999)], pics).size, 0, 'different size');
  assert.equal(matchPics([fileMsg('photo.jpg', T + 5 * 60_000, 311_000)], pics).size, 0, 'outside a minute either way of the upload finishing');
  assert.equal(matchPics([{ ...fileMsg('photo.jpg', T + 2000, 311_000), via: 'pc' } as DetailMessage], pics).size, 0, 'sent on the computer');
  const other = { ...fileMsg('x.png', T + 2000), file: { name: 'x.png', mime: 'image/png' } } as DetailMessage;
  assert.equal(matchPics([other], pics).size, 0, 'different name');
  // An old computer has only the English line (no file, no size): by name and time
  const old = { who: 'you', via: 'phone', text: 'I sent a file from my phone: .phone-inbox/photo (2).jpg (image/jpeg, 304 KB). Look only.', at: iso(T + 6000), sent_at: iso(T + 2500) } as DetailMessage;
  const two = [pic('a', { at: T, sentAt: T + 2000 }), pic('b', { at: T + 900, sentAt: T + 9000 })];
  assert.deepEqual(matchPics([old], two).get(old), [{ name: 'photo (2).jpg', id: 'a' }]);
  // Only the time of tapping send is known (killed before the upload finished): those within half an hour after count
  const late = pic('c', { at: T });
  assert.equal(matchPics([fileMsg('photo.jpg', T + 20 * 60_000)], [late]).size, 1);
  assert.equal(matchPics([fileMsg('photo.jpg', T + 40 * 60_000)], [late]).size, 0);
});

test('SP-3 pictures a new task carries arrive with the first line (in that line\'s images): matched one by one by name', () => {
  const first = { who: 'you', via: 'phone', text: 'look at these two', at: iso(T + 5000), sent_at: iso(T), images: [{ id: 'im_1', name: 'a.png' }, { id: 'im_2', name: 'b.png' }, { id: 'im_3' }] } as DetailMessage;
  const pics = [pic('x', { name: 'a.png', mime: 'image/png', at: T + 1, opened: true }), pic('y', { name: 'b.png', mime: 'image/png', at: T + 2, opened: true })];
  assert.deepEqual(matchPics([first], pics).get(first), [{ name: 'a.png', id: 'x' }, { name: 'b.png', id: 'y' }]);
});

test(`SP-4 stored for ${KEEP_DAYS} days: once sent, a copy is stored and its id recorded; still there after restart; files older than ${KEEP_DAYS} days and files not in the records are deleted`, async () => {
  const files = new Map<string, string>();
  let clock = T;
  let n = 0;
  const io: PicIO = {
    dir: () => '/lib/couchship-sent',
    mkdir: async () => {},
    readText: async (p) => files.get(p) ?? null,
    writeText: async (p, s) => void files.set(p, s),
    copy: async (from, to) => void files.set(to, `copy of ${from}`),
    unlink: async (p) => void files.delete(p),
    names: async () => [...files.keys()].map((k) => k.split('/').pop()!),
    now: () => clock,
    newId: () => `p_${++n}`,
  };
  sentPics.reset();
  await sentPics.use(io);
  outbox.add('pc::t9', { msgId: null, text: '', at: T, file: { name: 'photo.jpg', mime: 'image/jpeg', kind: 'image', uri: 'file:///tmp/pick/1.jpg', size: 5 }, uploading: true });
  outbox.add('pc::t9', { msgId: 'm', text: '', at: T + 1, file: { name: 'a.pdf', mime: 'application/pdf', kind: 'file', uri: 'file:///tmp/a.pdf' } });
  // Before it is stored, use the original local copy
  assert.equal(sentPics.uri(sentPics.list('pc::t9')[0]), 'file:///tmp/pick/1.jpg');
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(files.get('/lib/couchship-sent/p_1.jpg'), 'copy of /tmp/pick/1.jpg', 'what was copied is the copy that was sent');
  outbox.patch('pc::t9', T, { msgId: 'm9', uploading: undefined });
  await new Promise((r) => setTimeout(r, 10));
  const saved = JSON.parse(files.get('/lib/couchship-sent/index.json')!);
  assert.equal(saved.length, 1, 'non-pictures are not stored');
  assert.equal(saved[0].file, 'p_1.jpg');
  assert.equal(typeof saved[0].sentAt, 'number');
  assert.equal(saved[0].src, undefined, 'the original local address is not written to the record');
  // Restart: read back from the records, with the address computed afresh from this run's directory
  sentPics.reset();
  files.set('/lib/couchship-sent/half.jpg', 'x'); // killed halfway through saving
  await sentPics.use(io);
  assert.equal(sentPics.uri(sentPics.list('pc::t9')[0]), 'file:///lib/couchship-sent/p_1.jpg');
  assert.equal(files.has('/lib/couchship-sent/half.jpg'), false);
  // After 30 days: delete, after which fetch from the computer as before
  assert.equal(stale({ at: T }, T + (KEEP_DAYS - 1) * DAY), false);
  assert.equal(stale({ at: T }, T + KEEP_DAYS * DAY), true);
  clock = T + KEEP_DAYS * DAY + 1;
  sentPics.reset();
  await sentPics.use(io);
  assert.equal(files.has('/lib/couchship-sent/p_1.jpg'), false);
  assert.deepEqual(JSON.parse(files.get('/lib/couchship-sent/index.json')!), []);
  sentPics.reset();
});

test('SP-5 conversation page: the pictures you sent first use the copy stored on the phone (both in the conversation and when opened), the computer\'s preview only when they do not match; read at launch, deleted on sign-out', () => {
  const page = read('../screens/task/TaskDetailScreen.tsx');
  assert.match(page, /matchPics\(talk\?\.messages \?\? \[\], myPics\)/); // moved to before the conversation is laid out (a separately sent picture is placed by it)
  assert.match(page, /pics=\{it\.kind === 'message' \? picOf\.get\(it\.m\) : undefined\}/);
  assert.match(page, /if \(local\) out\.push\(<Picture key=\{`l-\$\{name\}-\$\{k\}`\} uri=\{local\.uri\}/, 'the local copy carries no full: opening it uses it, without asking the computer');
  assert.doesNotMatch(page, /outbox\.localFile/, 'no longer matched by file name');
  assert.match(read('../../App.tsx'), /void startSentPics\(\)/);
  assert.match(read('../services/session.tsx'), /clearSentPics\(\)/);
  assert.match(read('./sentPicsFs.ts'), /LibraryDirectoryPath/, 'iPhone stores it where the system does not clear on its own');
  assert.match(read('./sentPicsFs.ts'), /RNFS\.mkdir\(dir\(\), \{ NSURLIsExcludedFromBackupKey: true \}\)/, 'excluded from iPhone cloud backup (same as recordings)');
});

test('SP-6 a line you sent whose computer copy has not arrived: stays at the position it was sent, a faint line below, the last one carries "send now"; the small strip above the compose box is gone', () => {
  const o = (at: number, x: Partial<Parameters<typeof placeOf>[0][number]> = {}) => ({ msgId: `m${at}`, text: `line ${at}`, at, ...x });
  // The time of each row in the conversation: a line, the steps it did (the "in progress" rows whose time cannot be obtained are NaN), what it said later
  const times = [T, T + 5_000, NaN, T + 30_000];
  const list = [o(T + 1_000), o(T + 10_000), o(T + 40_000), o(T + 2_000, { opened: true as const })];
  const placed = placeOf(list, times);
  assert.deepEqual([...placed.before].map(([i, xs]) => [i, xs.map((x) => x.at)]), [[1, [T + 1_000]], [3, [T + 10_000]]], 'placed before the first thing in the conversation after it was sent: everything Claude said later is below it');
  assert.deepEqual(placed.tail.map((x) => x.at), [T + 40_000, T + 2_000], 'ones with nothing new after being sent, and a new task\'s first line: placed at the end of the conversation');
  assert.deepEqual(placeOf(list, []).tail.length, 4, 'conversation still empty: all at the end');
  // "Send now" follows only the last line of text; pictures and files, "Run" taps, answers used as a card answer, a new task's first line, and ones without an id do not count
  assert.equal(sendNowFor([o(T + 1), o(T + 2)])?.at, T + 2);
  assert.equal(sendNowFor([o(T + 1), o(T + 2, { file: { name: 'a.png', mime: 'image/png', kind: 'image' } as never })])?.at, T + 1);
  assert.equal(sendNowFor([o(T + 1), o(T + 2, { run: 'npm test' })])?.at, T + 1);
  assert.equal(sendNowFor([o(T + 1, { answer: true as const })]), null, 'an answer used as a card answer goes into the window immediately, and interrupting leaves no later line to hand in (a task stalled dead)');
  assert.equal(sendNowFor([o(T + 1, { opened: true as const }), { msgId: null, text: 'x', at: T + 2 }]), null);
  const page = read('../screens/task/TaskDetailScreen.tsx');
  assert.match(page, /const rowTimes = useMemo\(\(\) => timeline\.map\(\(it\) => itemAt\(it, placeAt\)\)/);
  assert.match(page, /const placed = placeOf\(pending, rowTimes\)/);
  assert.match(page, /\{placed\.before\.get\(i\)\?\.map\(bubble\)\}/, 'laid into the conversation by send time');
  assert.match(page, /\{placed\.tail\.map\(bubble\)\}/);
  assert.doesNotMatch(page, /QueuedStrip|stripOf/, 'the small strip above the compose box is gone');
  assert.match(page, /state === 'waiting' && \(quiet \|\| say\.answer\)\) line = null/, 'no faint line and no "send now" under an answer used as a card answer');
  assert.match(page, /sendNow=\{x === nowFor\}/, 'only the last line carries "send now"');
  assert.match(page, /!sendNow \|\| say\.file \|\| away \|\| say\.run \|\| !say\.msgId \? null/, 'pictures and files, a closed window, and "Run" taps have none');
  assert.match(page, /sync\.stop\(taskId, say\.msgId\)/, 'tapping affects only this line: carry its id, and the computer interrupts only if it is still queued');
  assert.match(read('./core.ts'), /type: 'task\.stop', task_id: taskId, \.\.\.\(sayMsgId \? \{ say_msg_id: sayMsgId \} : \{\}\)/);
  const zh = JSON.parse(read('../i18n/locales/zh-CN.json'));
  assert.equal(zh.detail.takenBubble, '它忙完手头的就看这句'); // zh-ok checks the zh-CN translation
  assert.equal(zh.detail.stopFirst, '马上发'); // zh-ok checks the zh-CN translation
  assert.equal(zh.detail.stopAsked, '已让它停下手头的，这就看这句'); // zh-ok checks the zh-CN translation
  assert.equal(zh.detail.takenAway, '窗口回来就看这句'); // zh-ok checks the zh-CN translation
  assert.equal(zh.detail.queuedStrip, undefined);
});
