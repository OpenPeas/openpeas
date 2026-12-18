// Thin interface over the local DB people.db: op-sqlite + SQLCipher in the app (db/opsqlite.ts),
// Node's built-in node:sqlite in tests (db/nodeDb.test-helper.ts). Code above this layer only knows this layer, not which DB is underneath.
// All reads and writes are queued into one line: op-sqlite allows only one transaction per connection at a time; reads and writes inside a transaction use the transaction's own handle and do not queue (otherwise it would wait on itself).
export type Param = string | number | null | Uint8Array;
export type Row = Record<string, unknown>;

/** What the real DB underneath must provide: run one statement and return the rows. op-sqlite's execute has this shape */
export type RawDb = {
  execute: (sql: string, params?: Param[]) => Promise<{ rows: Row[] }> | { rows: Row[] };
  close: () => void | Promise<void>;
};

export type Q = {
  run: (sql: string, params?: Param[]) => Promise<void>;
  all: <T = Row>(sql: string, params?: Param[]) => Promise<T[]>;
  get: <T = Row>(sql: string, params?: Param[]) => Promise<T | undefined>;
};
export type Db = Q & {
  /** The whole block runs in one transaction: if fn throws, the whole block rolls back */
  tx: <T>(fn: (q: Q) => Promise<T>) => Promise<T>;
  close: () => Promise<void>;
};

const num = (v: unknown) => (typeof v === 'bigint' ? Number(v) : v);
const plainRow = (r: Row): Row => {
  const o: Row = {};
  for (const k of Object.keys(r)) o[k] = num(r[k]);
  return o;
};

function direct(raw: RawDb): Q {
  const exec = async (sql: string, params?: Param[]) => (await raw.execute(sql, params ?? [])).rows.map(plainRow);
  return {
    run: async (sql, params) => void (await exec(sql, params)),
    all: async <T,>(sql: string, params?: Param[]) => (await exec(sql, params)) as T[],
    get: async <T,>(sql: string, params?: Param[]) => (await exec(sql, params))[0] as T | undefined,
  };
}

export function wrapDb(raw: RawDb): Db {
  const q = direct(raw);
  let tail: Promise<unknown> = Promise.resolve();
  let closed = false;
  const queue = <T,>(fn: () => Promise<T>): Promise<T> => {
    if (closed) return Promise.reject(Object.assign(new Error('db_closed'), { code: 'db_closed' }));
    const p = tail.then(fn, fn);
    tail = p.catch(() => {});
    return p;
  };
  return {
    run: (sql, params) => queue(() => q.run(sql, params)),
    all: (sql, params) => queue(() => q.all(sql, params)),
    get: (sql, params) => queue(() => q.get(sql, params)),
    tx: (fn) =>
      queue(async () => {
        await q.run('BEGIN IMMEDIATE');
        try {
          const out = await fn(q);
          await q.run('COMMIT');
          return out;
        } catch (e) {
          await q.run('ROLLBACK').catch(() => {});
          throw e;
        }
      }),
    close: () =>
      queue(async () => {
        closed = true;
        await raw.close();
      }),
  };
}

/** What the upgrade framework (db/migrate.ts) needs */
export const migrateDriver = (db: Db) => ({
  exec: (sql: string) => db.run(sql),
  scalar: async (sql: string) => {
    const r = await db.get(sql);
    return r ? Object.values(r)[0] : undefined;
  },
});
