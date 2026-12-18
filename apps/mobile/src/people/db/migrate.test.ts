// Local DB upgrade framework: run the version 1 tables for real on Node's built-in SQLite, then check it only upgrades forward, a failure rolls back the whole version, and a new DB is left alone.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { currentVersion, migrate, type Driver } from './migrate.ts';
import { MIGRATIONS } from './migrations.ts';

function open(): { db: DatabaseSync; drv: Driver } {
  const db = new DatabaseSync(':memory:');
  const drv: Driver = {
    exec: (sql) => db.exec(sql),
    scalar: (sql) => {
      const row = db.prepare(sql).get() as Record<string, unknown> | undefined;
      return row ? Object.values(row)[0] : undefined;
    },
  };
  return { db, drv };
}
const tables = (db: DatabaseSync) => (db.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all() as { name: string }[]).map((r) => r.name);

test('empty DB upgrades to latest: all tables are created and the version is recorded', async () => {
  const { db, drv } = open();
  const r = await migrate(drv);
  assert.deepEqual(r, { from: 0, to: MIGRATIONS.length, status: 'ok' });
  for (const t of ['contacts', 'profile_keys', 'device_lists', 'messages', 'asks', 'ask_events', 'files', 'outbox', 'inbox_cursor', 'self_meta', 'requests', 'blocks']) assert.ok(tables(db).includes(t), t);
  assert.equal(await currentVersion(drv), MIGRATIONS.length);
});

test('running again does nothing', async () => {
  const { drv } = open();
  await migrate(drv);
  assert.deepEqual(await migrate(drv), { from: MIGRATIONS.length, to: MIGRATIONS.length, status: 'ok' });
});

test('DB newer than the app (an older build was reinstalled): DB untouched, reports newer newer', async () => {
  const { db, drv } = open();
  await migrate(drv);
  db.exec('UPDATE schema_version SET version = 99');
  assert.deepEqual(await migrate(drv), { from: 99, to: 99, status: 'newer' });
});

test('one statement in a version fails: that whole version rolls back and the version does not advance', async () => {
  const { db, drv } = open();
  const list = [...MIGRATIONS, { version: MIGRATIONS.length + 1, name: 'bad', sql: ['CREATE TABLE extra_ok (x INTEGER)', 'THIS IS NOT SQL'] }];
  await assert.rejects(migrate(drv, list));
  assert.equal(await currentVersion(drv), MIGRATIONS.length);
  assert.ok(!tables(db).includes('extra_ok'));
});

test('version numbers must be consecutive from 1', async () => {
  const { drv } = open();
  await assert.rejects(migrate(drv, [{ version: 2, name: 'x', sql: [] }]));
});
