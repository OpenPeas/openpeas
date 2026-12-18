// Rename: the keychain service changes from pocketpane.* to couchship.*.
// One-time migration: entries that exist under the old name but not the new are moved as is and the old ones deleted; entries already under the new name are not overwritten, and the old ones are still deleted.
// Runs first when the app opens (services/resume.ts); afterwards reads and writes use only the new name. This file can be deleted in the next version.
// Does not touch the keychain library; the caller passes in the read and write functions, which makes unit testing easy.

/** The service suffixes used in the keychain (tokens.ts, pairing/store.ts, sync/store.ts) */
export const KEYCHAIN_NAMES = ['session', 'last', 'server', 'device', 'links', 'trust', 'entered', 'checks', 'notices', 'cache'] as const;

export const OLD_PREFIX = 'pocketpane.';
export const NEW_PREFIX = 'couchship.';

export type KeychainItem = { username: string; password: string };
export type KeychainIO = {
  get(service: string): Promise<KeychainItem | null>;
  set(service: string, item: KeychainItem): Promise<void>;
  reset(service: string): Promise<void>;
};

/** Returns which entries were moved (for tests and logs only). An entry that errors is skipped and does not block startup. */
export async function migrateKeychain(io: KeychainIO): Promise<string[]> {
  const moved: string[] = [];
  for (const name of KEYCHAIN_NAMES) {
    const from = OLD_PREFIX + name;
    const to = NEW_PREFIX + name;
    try {
      const old = await io.get(from);
      if (!old) continue;
      const cur = await io.get(to);
      if (!cur) {
        await io.set(to, old);
        moved.push(name);
      }
      await io.reset(from);
    } catch {
      // This entry cannot be moved: keep the old one and retry next time the app opens
    }
  }
  return moved;
}
