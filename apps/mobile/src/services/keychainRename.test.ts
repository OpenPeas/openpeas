import { test } from 'node:test';
import assert from 'node:assert/strict';
import { migrateKeychain, type KeychainIO, type KeychainItem } from './keychainRename.ts';

function fakeKc(init: Record<string, KeychainItem>, failOn?: string) {
  const m = new Map(Object.entries(init));
  const io: KeychainIO = {
    async get(s) {
      if (s === failOn) throw new Error('locked');
      return m.get(s) ?? null;
    },
    async set(s, v) {
      m.set(s, v);
    },
    async reset(s) {
      m.delete(s);
    },
  };
  return { m, io };
}

test('KR1 login and device identity under the old name are moved to the new name, and the old ones deleted', async () => {
  const { m, io } = fakeKc({
    'pocketpane.session': { username: 'session', password: '{"a":1}' },
    'pocketpane.device': { username: 'device', password: 'id' },
  });
  const moved = await migrateKeychain(io);
  assert.deepEqual(moved.sort(), ['device', 'session']);
  assert.deepEqual(m.get('couchship.session'), { username: 'session', password: '{"a":1}' });
  assert.deepEqual(m.get('couchship.device'), { username: 'device', password: 'id' });
  assert.equal(m.has('pocketpane.session'), false);
  assert.equal(m.has('pocketpane.device'), false);
});

test('KR2 entries already under the new name are not overwritten by the old ones, and the old ones are still deleted', async () => {
  const { m, io } = fakeKc({
    'pocketpane.session': { username: 'session', password: 'old' },
    'couchship.session': { username: 'session', password: 'new' },
  });
  assert.deepEqual(await migrateKeychain(io), []);
  assert.equal(m.get('couchship.session')!.password, 'new');
  assert.equal(m.has('pocketpane.session'), false);
});

test('KR3 with no old data nothing happens; running a second time changes nothing', async () => {
  const { m, io } = fakeKc({ 'couchship.last': { username: 'last', password: 'a@b.c' } });
  assert.deepEqual(await migrateKeychain(io), []);
  assert.deepEqual(await migrateKeychain(io), []);
  assert.deepEqual([...m.keys()], ['couchship.last']);
});

test('KR4 an entry that cannot be read is skipped and the old one is kept; the rest are moved', async () => {
  const { m, io } = fakeKc(
    {
      'pocketpane.trust': { username: 'trust', password: 't' },
      'pocketpane.links': { username: 'links', password: 'l' },
    },
    'pocketpane.trust',
  );
  assert.deepEqual(await migrateKeychain(io), ['links']);
  assert.equal(m.has('pocketpane.trust'), true);
  assert.equal(m.get('couchship.links')!.password, 'l');
});
