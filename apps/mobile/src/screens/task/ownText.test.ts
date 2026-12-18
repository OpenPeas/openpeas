// 3.5 The English the computer appends after your line is not shown; it is drawn as a thumbnail or file name instead.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ownText, splitSentFiles } from './ownText.ts';

test('3.5 new task with images: the path appended after the first line is split out, leaving only the words you wrote', () => {
  const s = splitSentFiles('what is going on with this\n\nI sent a file from my phone: /srv/p/.phone-inbox/005FB160.jpg (image/jpeg, 120 KB). Please take a look at it.');
  assert.deepEqual(s, { words: 'what is going on with this', files: ['005FB160.jpg'], missing: [] });
  const mac = splitSentFiles('take a look at this\n\nI put a file in for you: /p/.phone-inbox/a.png (12 KB). Please take a look at it.');
  assert.deepEqual(mac.files, ['a.png']);
  assert.equal(mac.words, 'take a look at this');
});

test('3.5 computer opened anyway after 60 seconds without all arriving: that image is recorded as not uploaded; ordinary text stays as is', () => {
  const s = splitSentFiles('look at the image\n\nA file from my phone did not arrive in time: B6C9.png.');
  assert.deepEqual(s, { words: 'look at the image', files: [], missing: ['B6C9.png'] });
  assert.deepEqual(splitSentFiles('an ordinary line\n\nsecond paragraph'), { words: 'an ordinary line\n\nsecond paragraph', files: [], missing: [] });
});

test('the reply given by tapping on the "suggest a new task" card is written as the button\'s words', () => {
  const tr = (k: string, o: Record<string, unknown> = {}) => `${k}:${o.title ?? ''}`;
  const here = 'From their phone or Mac (CouchShip), the user picked "Do it here" for the new task you offered, "read README": do it in this window, without starting another session.';
  const drop = 'From their phone or Mac (CouchShip), the user said the new task you offered, "read README", is not needed: do not start it.';
  // From 2026-12-13 it says truthfully whether it was the phone or the Mac; ones stored earlier with "phone or Mac" are still recognized
  for (const from of ['their phone', 'this Mac']) {
    assert.equal(ownText({ who: 'you', via: 'phone', text: here.replace('their phone or Mac', from) }, tr), 'pane.proposalSaidHere:read README');
    assert.equal(ownText({ who: 'you', via: 'phone', text: drop.replace('their phone or Mac', from) }, tr), 'pane.proposalSaidDrop:read README');
  }
  // Words the computer says after switching to the new name must also be recognized by the phone
  assert.equal(ownText({ who: 'you', via: 'phone', text: here.replace('CouchShip', 'OpenPeas') }, tr), 'pane.proposalSaidHere:read README');
  assert.equal(ownText({ who: 'you', via: 'phone', text: drop.replace('their phone or Mac (CouchShip)', 'this Mac (OpenPeas)') }, tr), 'pane.proposalSaidDrop:read README');
  assert.equal(ownText({ who: 'you', via: 'phone', text: here }, tr), 'pane.proposalSaidHere:read README');
  assert.equal(ownText({ who: 'you', via: 'phone', text: drop }, tr), 'pane.proposalSaidDrop:read README');
});
