// The local DB upgrade framework: the schema_version table records the current version, upgrades go one version at a time in order, each version in one transaction, and a failure rolls back the whole version.
// A higher version (an older app was reinstalled) leaves the DB alone and reports 'newer': an old app must not change a new DB (upgrade forward only).
// How the DB is opened is supplied by the caller (Driver): op-sqlite in the app, Node's built-in node:sqlite in tests.
import { MIGRATIONS, type Migration } from './migrations.ts';

export type Driver = {
  exec: (sql: string) => void | Promise<void>;
  /** Query one row, one column: returns undefined if none undefined */
  scalar: (sql: string) => unknown | Promise<unknown>;
};

export type MigrateResult = { from: number; to: number; status: 'ok' | 'newer' };

export async function currentVersion(db: Driver): Promise<number> {
  await db.exec('CREATE TABLE IF NOT EXISTS schema_version (id INTEGER PRIMARY KEY CHECK (id = 1), version INTEGER NOT NULL)');
  const v = await db.scalar('SELECT version FROM schema_version WHERE id = 1');
  return typeof v === 'number' ? v : typeof v === 'bigint' ? Number(v) : 0;
}

export async function migrate(db: Driver, list: Migration[] = MIGRATIONS): Promise<MigrateResult> {
  const sorted = [...list].sort((a, b) => a.version - b.version);
  sorted.forEach((m, i) => {
    if (m.version !== i + 1) throw new Error(`migration versions must be 1..n without gaps (got ${m.version} at ${i})`);
  });
  const from = await currentVersion(db);
  const latest = sorted.length ? sorted[sorted.length - 1].version : 0;
  if (from > latest) return { from, to: from, status: 'newer' };
  for (const m of sorted) {
    if (m.version <= from) continue;
    await db.exec('BEGIN');
    try {
      for (const s of m.sql) await db.exec(s);
      await db.exec(`INSERT INTO schema_version (id, version) VALUES (1, ${m.version}) ON CONFLICT(id) DO UPDATE SET version = excluded.version`);
      await db.exec('COMMIT');
    } catch (e) {
      await db.exec('ROLLBACK');
      throw e;
    }
  }
  return { from, to: latest, status: 'ok' };
}
