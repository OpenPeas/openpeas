import { test } from 'node:test';
import assert from 'node:assert/strict';
import { askedLine } from './askedLine.ts';

const tr = (k: string, o?: Record<string, unknown>) => `${k}${o ? JSON.stringify(o) : ''}`;

test('who asked: names they gave, how many more, a count, someone, or nothing from an older computer', () => {
  assert.equal(askedLine({ asked_by: ['Sam'], asked_n: 1 }, tr), 'clone.askedBy{"names":"Sam"}');
  assert.equal(askedLine({ asked_by: ['Sam', 'Lin'], asked_n: 2 }, tr), 'clone.askedBy{"names":"Samclone.askedSepLin"}');
  assert.equal(askedLine({ asked_by: ['Sam'], asked_n: 3 }, tr), 'clone.askedByMore{"names":"Sam","more":2}');
  assert.equal(askedLine({ asked_by: [], asked_n: 4 }, tr), 'clone.askedByN{"n":4}');
  assert.equal(askedLine({ asked_by: [], asked_n: 1 }, tr), 'clone.askedBySomeone');
  assert.equal(askedLine({}, tr), null);
});
