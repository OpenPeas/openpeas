// When "the new phone wants me to tap Allow" cannot be read it is treated as on; the 6-digit check must not be skipped just because the server left out a field.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { needsCheck, checkSteps } from './access.ts';
import type { AccessPc } from './trust.ts';

const base = (over: Record<string, unknown>): AccessPc =>
  ({ pc_device_id: 'd_' + 'b'.repeat(24), label: 'Mac', online: true, last_seen_at: null, state: 'waiting', request_id: 'ar_1', pc_sign_public_key: 'x', pc_agree_public_key: 'y', pc_signature: null, committed: false, pc_nonce: null, ...over }) as any;

test('AX-1 the server gave no require_approval (field missing or null): treated as on, the 6-digit check still runs (lock first)', () => {
  for (const over of [{}, { require_approval: undefined }, { require_approval: null }, { origin: 'phone_join' }]) {
    const pc = base(over);
    delete (pc as any).require_approval;
    if ('require_approval' in over) (pc as any).require_approval = (over as any).require_approval;
    assert.equal(needsCheck(pc), true, `require_approval=${JSON.stringify((over as any).require_approval)} skipped the check`);
    assert.equal(checkSteps([pc], {}).length, 1);
  }
});

test('AX-2 only an explicit false skips the check (a phone_join with the switch off); a non-boolean ("false", 0) is also treated as on', () => {
  assert.equal(needsCheck(base({ require_approval: false })), false);
  assert.equal(needsCheck(base({ require_approval: 'false' })), true);
  assert.equal(needsCheck(base({ require_approval: 0 })), true);
});

function walk(d: string, out: string[] = []): string[] {
  for (const n of readdirSync(d)) {
    const p = path.join(d, n);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.tsx?$/.test(p) && !/\.test\.ts$/.test(p)) out.push(p);
  }
  return out;
}

test('AX-3 "the new phone wants me to tap Allow" can only be changed on the computer, and the phone has no place to change it (no request carrying require_approval is sent)', () => {
  const SRC = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
  const bad = walk(SRC).filter((f) => {
    const s = readFileSync(f, 'utf8');
    return /require_approval\s*:/.test(s.replace(/export type[\s\S]*?;\n/g, '').replace(/^\s*require_approval: boolean;$/gm, '')) && /JSON\.stringify|request\(|body/.test(s);
  });
  assert.deepEqual(bad.map((f) => path.relative(SRC, f)), []);
});

// ---- Added after review ----
import { accessRows } from './access.ts';
import { newIdentity } from './identity.ts';
test('AX-4 the status of a phone on a computer that cannot be obtained (state missing) is treated as still waiting, not as usable, and does not produce undefined', () => {
  const me = newIdentity();
  const meKeys = { id: me.id, signPub: me.signPub, agreePub: me.agreePub };
  const pc: any = base({ require_approval: true });
  delete pc.state;
  const [r]: any = accessRows([pc], {}, meKeys, {});
  assert.equal(r.state, 'waiting');
});
