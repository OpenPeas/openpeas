// Stand-in DB for tests: Node's built-in node:sqlite, wired to the same execute shape as op-sqlite (RawDb in db/db.ts).
// Given a file path it is a real file: close it and open the same path again to simulate "kill the app and reopen". The app does not reference it.
import { DatabaseSync } from 'node:sqlite';
import { wrapDb, type Db, type Param, type Row } from './db.ts';

export function openNodeDb(path = ':memory:'): Db {
  const db = new DatabaseSync(path);
  return wrapDb({
    execute: (sql: string, params: Param[] = []) => {
      const st = db.prepare(sql);
      // Only queries have rows; BEGIN, INSERT and the like use run
      if (st.columns().length === 0) {
        st.run(...(params as never[]));
        return { rows: [] };
      }
      return { rows: st.all(...(params as never[])) as Row[] };
    },
    close: () => db.close(),
  });
}
