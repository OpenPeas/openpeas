// Two bugs: "only one image was sent but two appear in the conversation" and "the image and text were sent together, the window received them long ago, yet the image is still stuck on 'waiting for this turn to finish to hand it over'".
// All data is made up, the real ledger is not touched.
//
// What was found: the image sent from the phone (the small strip above the composer, the local one at the bottom of the conversation) is only withdrawn once the computer's item is recognized as it, and recognition goes by file name.
// (1) The computer renames a file with the same name when saving (every iPhone image is called photo.jpg, saved as photo (13).jpg): matching pictures in the conversation (matchPics) strips " (13)" and recognizes it,
//    but recognizing "handed over" (echoes) did not strip it and failed - so the computer's item drew the local image and the local image was still treated as not handed over: two in the conversation, and the small strip kept hanging.
// (2) Text and image sent together, the computer waits for the images to all arrive and hands over one combined item (the images are in that line's images): recognizing "handed over" only accepted images carried this way on the first line of a new task, so this kind was always treated as not handed over.
// (3) For an image sent alone the computer records the moment the upload finished, by which time the window had done several steps this turn and the image was placed after those steps; now it is placed back at the moment "sent" was tapped.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { echoes, stillMine, sameFile, type Outgoing } from '../../sync/outbox.ts';
import { matchPics, picPlaces, type SentPic } from '../../sync/sentPics.ts';
import { buildTimeline, type Item } from './timeline.ts';
import type { DetailMessage, TaskDetail } from '../../sync/ledger.ts';

const T = Date.UTC(2026, 11, 8, 11, 0, 0);
const iso = (ms: number) => new Date(ms).toISOString();

const minePic = (at: number, x: Partial<Outgoing> = {}): Outgoing => ({ msgId: 'f1', text: '', at, file: { name: 'photo.jpg', mime: 'image/jpeg', kind: 'image', uri: 'file:///tmp/a.jpg', size: 300_000 }, ...x });
const sentPic = (at: number, x: Partial<SentPic> = {}): SentPic => ({ id: 'p1', task: 'pc::t', name: 'photo.jpg', mime: 'image/jpeg', at, size: 300_000, ...x });

test('the computer saves photo.jpg as photo (13).jpg, and the one sent alone is still recognized as this one - the local one is no longer drawn extra (the small strip became obsolete)', () => {
  assert.equal(sameFile('photo (13).jpg', 'photo.jpg'), true);
  assert.equal(sameFile('photo.jpg', 'Photo (2).JPG'), true);
  assert.equal(sameFile('photo (13).jpg', 'other.jpg'), false);
  const mine = minePic(T);
  // Uploaded for 20 seconds, the computer item's sent_at is the moment the upload finished
  const pc = { who: 'you', via: 'phone', text: 'I sent a file from my phone: .phone-inbox/photo (13).jpg (image/jpeg, 293 KB). Look only.', at: iso(T + 40_000), sent_at: iso(T + 20_000), file: { name: 'photo (13).jpg', mime: 'image/jpeg', size: 300_000 } } as DetailMessage;
  assert.equal(echoes(pc, mine), true);
  assert.deepEqual(stillMine([mine], [pc]), [], 'the local one is no longer drawn');
});

test('text and image sent together, the computer combines them into one (images in images): the text and every image count as handed over', () => {
  const words: Outgoing = { msgId: 's1', text: 'take a look at these two', at: T + 2 };
  const a = minePic(T, { withSay: true, msgId: 'f1' });
  const b = minePic(T + 1, { withSay: true, msgId: 'f2', file: { name: 'photo.jpg', mime: 'image/jpeg', kind: 'image', uri: 'file:///tmp/b.jpg' } });
  const pc = { who: 'you', via: 'phone', text: 'take a look at these two', at: iso(T + 30_000), sent_at: iso(T + 3), images: [{ id: 'i1', name: 'photo.jpg' }, { id: 'i2', name: 'photo (2).jpg' }] } as DetailMessage;
  assert.deepEqual(stillMine([a, b, words], [pc]), [], 'all three are replaced by the computer\'s item');
  // Only one merged in (the other missed it): the one that missed stays as before
  const one = { ...pc, images: [{ id: 'i1', name: 'photo.jpg' }] } as DetailMessage;
  assert.deepEqual(stillMine([a, b, words], [one]), [b]);
  // The earlier behaviour stays: ordinary images sent alone do not treat a same-named image carried by a previous line as "already arrived"
  assert.equal(echoes(pc, minePic(T)), false);
  // Those sent with text must also match in time: a same-named image carried by a line from nearly a minute ago does not count
  assert.equal(echoes({ ...pc, sent_at: iso(T - 50_000) } as DetailMessage, a), false);
});

test('an image sent alone is placed at the moment "sent" was tapped (after the text sent in the same tap), not after the steps the window has already done this turn; an image appears only once', () => {
  const words = { who: 'you', via: 'phone', text: 'look at this picture', at: iso(T + 50), sent_at: iso(T) } as DetailMessage;
  const file = { who: 'you', via: 'phone', text: 'I sent a file from my phone: .phone-inbox/photo (13).jpg (image/jpeg, 293 KB). Look only.', at: iso(T + 26_000), sent_at: iso(T + 25_000), file: { name: 'photo (13).jpg', mime: 'image/jpeg', size: 300_000 } } as DetailMessage;
  const d = {
    messages: [words, file],
    steps: [
      { kind: 'read', at: iso(T + 8000), file: 'a.ts' },
      { kind: 'edit', at: iso(T + 15_000), file: 'b.ts' },
    ],
    commands: [],
  } as unknown as TaskDetail;
  const pics = [sentPic(T, { sentAt: T + 25_000 })];
  const match = matchPics(d.messages!, pics);
  assert.equal(match.get(file)?.[0]?.id, 'p1', 'the computer\'s item draws the local one');
  const order = (items: Item[]) => items.map((it) => (it.kind === 'message' ? (it.m === words ? 'words' : 'pic') : it.kind));
  // Before: the image was placed after the steps of this turn
  assert.deepEqual(order(buildTimeline(d, { busy: true, window: 'open' } as never)), ['words', 'fold', 'pic']);
  // Now: right after that line
  const placed = buildTimeline(d, { busy: true, window: 'open' } as never, picPlaces(match, pics));
  assert.deepEqual(order(placed), ['words', 'pic', 'fold']);
  // The local one is also recognized as handed over: only this one in the conversation
  assert.deepEqual(stillMine([minePic(T)], d.messages!), []);
});

test('ones merged with the text, or that cannot be matched to a local one, do not move', () => {
  const together = { who: 'you', via: 'phone', text: 'take a look', at: iso(T + 20_000), sent_at: iso(T), images: [{ id: 'i1', name: 'photo.jpg' }] } as DetailMessage;
  const pics = [sentPic(T)];
  assert.equal(picPlaces(matchPics([together], pics), pics).size, 0, 'a merged one was already at that line\'s position');
  assert.equal(picPlaces(new Map(), pics).size, 0);
});

test('an image sent with text is recorded on the phone as "sent with text", and the page places images sent alone at the moment send was tapped', () => {
  const compose = readFileSync(new URL('../../sync/composeFiles.ts', import.meta.url), 'utf8');
  assert.match(compose, /'say_msg_id' in target/);
  assert.match(compose, /withSay: true/);
  const page = readFileSync(new URL('./TaskDetailScreen.tsx', import.meta.url), 'utf8');
  assert.match(page, /picPlaces\(picMatch, myPics\)/);
  assert.match(page, /last_turn_at: turnAt \} : undefined, placeAt\)/);
});

test('two sent in a row are both named photo.jpg; the first comes back as photo (12).jpg while the second is still uploading - the second is not withdrawn; when both come back each matches its own, each drawn once', () => {
  const first = minePic(T, { msgId: 'f1', file: { name: 'photo.jpg', mime: 'image/jpeg', kind: 'image', uri: 'file:///tmp/1.jpg', size: 311_000 } });
  const second = minePic(T + 1, { msgId: null, uploading: true, file: { name: 'photo.jpg', mime: 'image/jpeg', kind: 'image', uri: 'file:///tmp/2.jpg', size: 288_000 } });
  const back = (n: number, size: number | undefined, sent: number) =>
    ({ who: 'you', via: 'phone', text: `I sent a file from my phone: .phone-inbox/photo (${n}).jpg (image/jpeg, 300 KB). Look only.`, at: iso(sent + 2000), sent_at: iso(sent), file: { name: `photo (${n}).jpg`, mime: 'image/jpeg', ...(size !== undefined ? { size } : {}) } }) as DetailMessage;
  const p12 = back(12, 311_000, T + 8000);
  // The second is still uploading: not counted as handed over (before, the same name counted, and 5 seconds later it was deleted from the outbox, so not even one could be seen)
  assert.equal(echoes(p12, second), false);
  assert.deepEqual(stillMine([first, second], [p12]), [second]);
  // One that failed to upload does not count either: kept, and can be "sent again"
  assert.equal(stillMine([first, { ...second, uploading: 'failed' }], [p12]).length, 1);
  // Uploaded, but the second differs in size from the first's item: not matched to it
  const sent2: Outgoing = { ...second, msgId: 'f2', uploading: undefined };
  assert.equal(echoes(p12, sent2), false, 'both sides know the sizes must be equal');
  // Both come back: one to one, each withdraws its own
  const p13 = back(13, 288_000, T + 12_000);
  assert.deepEqual(stillMine([first, sent2], [p12, p13]), []);
  // Only one comes back: only one is covered (even if neither side knows the size)
  const noSize = (x: Outgoing): Outgoing => ({ ...x, file: { ...x.file!, size: undefined } });
  assert.equal(stillMine([noSize(first), noSize(sent2)], [back(12, undefined, T + 8000)]).length, 1);
  // Matching pictures in the conversation also matches each to its own: one image is drawn only once
  const pics = [sentPic(T, { id: 'a', size: 311_000, sentAt: T + 8000 }), sentPic(T + 1, { id: 'b', size: 288_000, sentAt: T + 12_000 })];
  const match = matchPics([p12, p13], pics);
  assert.equal(match.get(p12)?.[0]?.id, 'a');
  assert.equal(match.get(p13)?.[0]?.id, 'b');
});

test('at wrap-up it is one to one (using the copy matched by stillMine), no longer withdrawing with some(echoes)', () => {
  const page = readFileSync(new URL('./TaskDetailScreen.tsx', import.meta.url), 'utf8');
  assert.match(page, /const done = mine\.filter\(\(x\) => \(x\.opened && saidFirst\) \|\| !pending\.includes\(x\)\);/);
  assert.doesNotMatch(page, /const done = [^\n]*some\(\(m\) => echoes\(m, x\)\)/);
});
