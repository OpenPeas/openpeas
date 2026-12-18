// How remark, tier and fingerprints merge: only the field carried is touched; a copy filled in from another device never overwrites a newer one. The computer side runs the same examples (crates/core/src/people/contact_meta.rs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mergeMeta, metaOf } from './contactMeta.ts';

test('changes only one field: absent fields count as untouched; null and [] clear', () => {
  const a = mergeMeta({}, metaOf({ remark: 'Old Li', tier: 'receive_work', scanned_fpr: ['f1'] }), 100).meta;
  const b = mergeMeta(a, metaOf({ type: 'self.contact.meta', peer: 'a_li', remark: 'Bob' }), 200);
  assert.deepEqual(b, { meta: { remark: 'Bob', tier: 'receive_work', scanned_fpr: ['f1'], at: { remark: 200, tier: 100, scanned_fpr: 100 } }, changed: ['remark'] });
  const c = mergeMeta(b.meta, metaOf({ remark: null, tier: null, scanned_fpr: [] }), 300).meta;
  assert.deepEqual([c.remark, c.tier, c.scanned_fpr], [null, null, []]);
  assert.deepEqual(metaOf({ remark: 7, tier: 'boss', scanned_fpr: 'x', at: 'y' }), {}, 'malformed ones count as absent');
});

test('filled in from another device: missing ones are added and newer ones replace, older ones never overwrite; each field counts separately; the written time cannot be later than the envelope', () => {
  const cur = { tier: 'me' as const, at: { tier: 500 } };
  const got = metaOf({ remark: 'Old Li', tier: 'receive_work', at: { remark: 50, tier: 400 } });
  assert.deepEqual(mergeMeta(cur, got, 600, true), { meta: { remark: 'Old Li', tier: 'me', at: { remark: 50, tier: 500 } }, changed: ['remark'] });
  const newer = metaOf({ tier: 'receive', at: { tier: 9_999 } });
  assert.deepEqual(mergeMeta(cur, newer, 600, true).meta, { tier: 'receive', at: { tier: 600 } });
  // The same fill-in again: nothing changes
  const once = mergeMeta(cur, got, 600, true).meta;
  assert.deepEqual(mergeMeta(once, got, 600, true).changed, []);
});

test('how work they send is let through: only three kinds are accepted, changed only when carried, null clears (when deleting a person)', () => {
  const a = mergeMeta({ tier: 'receive' as const, at: { tier: 100 } }, metaOf({ take_mode: 'edits' }), 200);
  assert.deepEqual(a, { meta: { tier: 'receive', take_mode: 'edits', at: { tier: 100, take_mode: 200 } }, changed: ['take_mode'] });
  assert.deepEqual(metaOf({ take_mode: 'bypass' }), {}, 'unknown ones count as absent');
  assert.equal(mergeMeta(a.meta, metaOf({ take_mode: null }), 300).meta.take_mode, null);
});
