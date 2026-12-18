// Three checks when opening people.db: refuse to open without SQLCipher; delete and rebuild if the key does not match; delete and rebuild if the DB belongs to another account.
// op-sqlite op-sqlite is not installed on this machine, so node:sqlite plays a module of the same shape (when the key does not match, nothing but cipher_version can be read, just like SQLCipher).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openPeopleDb, type OpModule } from './opsqlite.ts';
import * as R from '../repo.ts';

function fakeOp(dir: string, o: { cipher?: boolean } = {}): OpModule {
  const keys = new Map<string, string | undefined>();
  return {
    open({ name, encryptionKey }) {
      const file = path.join(dir, name);
      if (!existsSync(file)) keys.set(file, encryptionKey);
      const ok = keys.get(file) === encryptionKey;
      const d = new DatabaseSync(file);
      return {
        execute: async (sql: string, params: unknown[] = []) => {
          if (/^PRAGMA cipher_version/i.test(sql)) return { rows: o.cipher === false ? [] : [{ cipher_version: '4.6.1 community' }] };
          if (!ok) throw new Error('file is not a database');
          const st = d.prepare(sql);
          if (st.columns().length === 0) {
            st.run(...(params as never[]));
            return { rows: [] };
          }
          return { rows: st.all(...(params as never[])) as Record<string, unknown>[] };
        },
        close: () => d.close(),
        delete: () => {
          d.close();
          rmSync(file, { force: true });
          keys.delete(file);
        },
      };
    },
  };
}

test('by the way: a build without SQLCipher (cipher_version not found) refuses to open and does not create a plaintext DB', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'opsql-'));
  try {
    const r = await openPeopleDb('k1', 'a_me', fakeOp(dir, { cipher: false }));
    assert.deepEqual(r, { why: 'no_cipher' });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('by the way: key mismatch deletes and rebuilds; a DB of another account is deleted and rebuilt (not silently falling back to JSON); same account and same key opens as usual with data still there', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'opsql-'));
  try {
    const m = fakeOp(dir);
    const first = await openPeopleDb('k1', 'a_me', m);
    assert.ok('db' in first);
    await R.setMeta(first.db, 'account', 'a_me');
    await first.db.close();
    // Same account, same key: opens as usual, data still there
    const again = await openPeopleDb('k1', 'a_me', m);
    assert.ok('db' in again && !again.rebuilt);
    assert.equal(await R.getMeta(again.db, 'account'), 'a_me');
    await again.db.close();
    // Another account: delete and rebuild
    const other = await openPeopleDb('k1', 'a_other', m);
    assert.ok('db' in other);
    assert.equal(other.rebuilt, 'account');
    assert.equal(await R.getMeta(other.db, 'account'), undefined);
    await R.setMeta(other.db, 'account', 'a_other');
    await other.db.close();
    // Key changed (the one in the keychain was lost and regenerated): cannot be read, delete and rebuild
    const rekey = await openPeopleDb('k2', 'a_other', m);
    assert.ok('db' in rekey);
    assert.equal(rekey.rebuilt, 'key');
    assert.equal(await R.getMeta(rekey.db, 'account'), undefined);
    await rekey.db.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});


test('recheck 3: only "file is not a database" deletes and rebuilds; other read errors (disk, locked, not unlocked) do not open this time and do not delete', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'opsql-'));
  try {
    const m = fakeOp(dir);
    const first = await openPeopleDb('k1', 'a_me', m);
    assert.ok('db' in first);
    await R.setMeta(first.db, 'account', 'a_me');
    await first.db.close();
    let deleted = false;
    const broken: OpModule = {
      open(o) {
        const raw = m.open(o);
        return { ...raw, execute: async (sql: string, p?: unknown[]) => (/cipher_version/i.test(sql) ? raw.execute(sql, p as never) : Promise.reject(Object.assign(new Error('disk I/O error'), { code: 10 }))), delete: () => void (deleted = true) };
      },
    };
    assert.deepEqual(await openPeopleDb('k1', 'a_me', broken), { why: 'error' });
    assert.equal(deleted, false, 'must not delete');
    const later = await openPeopleDb('k1', 'a_me', m);
    assert.ok('db' in later && !later.rebuilt);
    assert.equal(await R.getMeta(later.db, 'account'), 'a_me', 'data is still there');
    await later.db.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
