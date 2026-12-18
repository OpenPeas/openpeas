// App Opens people.db for real in the app: op-sqlite + SQLCipher.
// [Not installed yet] installing dependencies on this machine is heavy, so it is installed at unified build time:
//   add "@op-engineering/op-sqlite" to package.json, and add "op-sqlite": { "sqlcipher": true } (use the SQLCipher build for the whole package); then pod install.
// When not installed, require fails and openPeopleDb returns no_native: contacts keep using the encrypted JSON of the first version (store.ts), and the conversation page is not registered (it does not pretend to work).
// Metro Metro allows optional dependencies by default, so a require inside try/catch bundles even when not installed.
// The DB lives in the app's own directory (op-sqlite's default location), not in the App Group: the notification extension only reads the small people-notify/ directory (notifyCatalog.ts).
// Three checks when opening:
// 1. Query PRAGMA cipher_version once; if it cannot be found this is a build without SQLCipher (the DB would be plaintext): refuse to open;
// 2. Key mismatch (only SQLITE_NOTADB counts): delete and rebuild, do not silently fall back to JSON; other read errors do not open this time and are retried next time;
// 3. The DB belongs to another account: delete and rebuild.
import { prepareDb, getMeta } from '../repo.ts';
import { wrapDb, type Db, type Param, type Row } from './db.ts';

export type OpDb = {
  execute: (sql: string, params?: Param[]) => Promise<{ rows?: Row[] | { _array?: Row[] } }>;
  close: () => void;
  delete?: () => void;
};
export type OpModule = { open: (o: { name: string; encryptionKey?: string; location?: string }) => OpDb };

function load(): OpModule | null {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    return require('@op-engineering/op-sqlite') as OpModule;
  } catch {
    return null;
  }
}

export const DB_NAME = 'people.db';

/** Whether op-sqlite is installed (checked before the conversation page registers) */
export const hasNativeDb = () => load() !== null;

const rowsOf = (r: { rows?: Row[] | { _array?: Row[] } }) => (Array.isArray(r.rows) ? r.rows : (r.rows?._array ?? []));
const wrap = (raw: OpDb): Db =>
  wrapDb({
    // In the new version rows is an array; the old version has { _array }
    execute: async (sql, params) => ({ rows: rowsOf(await raw.execute(sql, params ?? [])) }),
    close: () => raw.close(),
  });

async function cipherOn(raw: OpDb): Promise<boolean> {
  try {
    const v = rowsOf(await raw.execute('PRAGMA cipher_version'))[0];
    return !!v && Object.values(v).some((x) => typeof x === 'string' && x.length > 0);
  } catch {
    return false;
  }
}
/** SQLITE_NOTADB (26, "file is not a database"): only a key mismatch gives this; reads that fail from disk, being locked, or iOS not unlocked after boot give other errors */
export function isNotADb(e: unknown): boolean {
  const x = e as { code?: unknown; message?: unknown } | null;
  if (x?.code === 26 || x?.code === 'SQLITE_NOTADB') return true;
  return typeof x?.message === 'string' && /file is not a database|SQLITE_NOTADB|\(code 26\)/i.test(x.message);
}
async function readable(raw: OpDb): Promise<'ok' | 'notadb' | 'error'> {
  try {
    await raw.execute('SELECT count(*) AS n FROM sqlite_master');
    return 'ok';
  } catch (e) {
    return isNotADb(e) ? 'notadb' : 'error';
  }
}

export type OpenResult = { db: Db; rebuilt?: 'key' | 'account' } | { why: 'no_native' | 'no_cipher' | 'newer' | 'cant_rebuild' | 'error' };

/**
 * key: the DB key in the keychain (64 hex digits, the SQLCipher passphrase); account: the currently signed-in account.
 * m lets tests swap in a stand-in (not passed in the app).
 */
export async function openPeopleDb(key: string, account: string, m: OpModule | null = load()): Promise<OpenResult> {
  if (!m) return { why: 'no_native' };
  const open = () => m.open({ name: DB_NAME, encryptionKey: key });
  try {
    let raw = open();
    if (!(await cipherOn(raw))) {
      raw.close();
      return { why: 'no_cipher' };
    }
    let rebuilt: 'key' | 'account' | undefined;
    const rebuild = (): boolean => {
      if (!raw.delete) {
        raw.close();
        return false;
      }
      raw.delete();
      raw = open();
      return true;
    };
    const r = await readable(raw);
    if (r === 'error') {
      // Other read errors (disk, locked, woken in the background before unlock after boot): do not open or delete this time, retry next time
      raw.close();
      return { why: 'error' };
    }
    if (r === 'notadb') {
      if (!rebuild()) return { why: 'cant_rebuild' };
      rebuilt = 'key';
    }
    let db = wrap(raw);
    const owner = await getMeta<string>(db, 'account').catch(() => undefined);
    if (owner && owner !== account) {
      if (!rebuild()) return { why: 'cant_rebuild' };
      rebuilt = 'account';
      db = wrap(raw);
    }
    if ((await prepareDb(db)) !== 'ok') {
      await db.close();
      return { why: 'newer' };
    }
    return rebuilt ? { db, rebuilt } : { db };
  } catch {
    return { why: 'error' };
  }
}

/** Sign out: delete the whole DB file (op-sqlite's delete; no DB if not installed) */
export function deletePeopleDb(key: string | null): void {
  const m = load();
  if (!m) return;
  try {
    const raw = m.open({ name: DB_NAME, ...(key ? { encryptionKey: key } : {}) });
    raw.delete?.();
  } catch {
    // Cannot open (the key is already deleted): leaving the file is useless as it cannot be decrypted; the next sign-in creates a new one with a new key
  }
}
