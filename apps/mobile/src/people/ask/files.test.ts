import test from 'node:test';
import assert from 'node:assert/strict';
import { addFiles, ASK_FILE_MAX, ASK_FILES_MAX, attachmentsOf, blobIdsOf } from './files.ts';
import type { Picked } from '../../sync/upload.ts';

const f = (name: string, x: Partial<Picked> = {}): Picked => ({ uri: `file:///${name}`, name, size: 10, mime: 'application/octet-stream', kind: 'file', ...x });

test('entrusting can attach images, PDF, Word, spreadsheets; others, oversized, empty, or over the count cannot be added, and the first reason is given', () => {
  const ok = ['a.png', 'b.HEIC', 'c.pdf', 'd.docx', 'e.xlsx', 'g.csv', 'h.doc', 'i.xls'].map((n) => f(n));
  assert.deepEqual(addFiles([], ok), { files: ok });
  assert.deepEqual(addFiles([], [f('run.sh'), f('a.png')]), { files: [f('a.png')], refused: { why: 'type', name: 'run.sh' } });
  assert.equal(addFiles([], [f('v.mov', { kind: 'video' })]).refused?.why, 'type');
  assert.equal(addFiles([], [f('a.pdf', { size: ASK_FILE_MAX + 1 })]).refused?.why, 'big');
  assert.equal(addFiles([], [f('a.pdf', { size: ASK_FILE_MAX })]).refused, undefined);
  assert.equal(addFiles([], [f('a.pdf', { size: 0 })]).refused?.why, 'empty');
  const many = addFiles([], Array.from({ length: 11 }, (_, i) => f(`${i}.png`)));
  assert.equal(many.files.length, ASK_FILES_MAX);
  assert.equal(many.refused?.why, 'many');
  // The same one is not added twice; photos compressed to JPEG are named by the real type
  assert.equal(addFiles(ok, [ok[0]]).files.length, ok.length);
  assert.equal(addFiles([], [f('IMG_1.HEIC', { kind: 'image', mime: 'image/jpeg' })]).files[0].name, 'IMG_1.jpg');
});

test('attachment references: unrecognised ones are skipped; sending reports the attachment and delivery-screenshot ids, no duplicates, at most 10', () => {
  const ref = (n: number) => ({ blob_id: `b_${n}`, file_key: 'k', sha256: 's', mime: 'image/png', size: 1, name: `${n}.png` });
  assert.deepEqual(attachmentsOf({ attachments: [ref(1), null, { name: 'x' }] }), [ref(1)]);
  assert.deepEqual(attachmentsOf(undefined), []);
  assert.deepEqual(blobIdsOf({ attachments: [ref(1), ref(1)], items: [{ evidence: [ref(2)] }, {}] }), ['b_1', 'b_2']);
  assert.equal(blobIdsOf({ attachments: Array.from({ length: 12 }, (_, i) => ref(i)) }).length, 10);
  assert.deepEqual(blobIdsOf({ text: 'x' }), []);
});
