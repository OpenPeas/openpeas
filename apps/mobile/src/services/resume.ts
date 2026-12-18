// On app open, restore the last sign-in: switch the server address, read the session from the keychain, and for a signed-in user register the phone, connect to PCs, and register push and the Dynamic Island.
// Called from two places: when SessionProvider first mounts (a normal app open), and the background JS task (no UI) when a button is tapped on the Android ongoing notification after the process was killed
// (liveactivity/headless.ts). If the background task ran first, the UI gets the same result when it mounts and does not sign in or connect to the relay a second time.
import { setApiBase } from './api';
import { loadSaved, loadSavedServer, type SavedAccount } from './tokens.ts';
import { boot } from '../pairing/store.ts';
import { startPush } from '../push/push.ts';
import { startLiveActivity } from '../liveactivity/liveActivity.ts';
import * as Keychain from 'react-native-keychain';
import { migrateKeychain } from './keychainRename.ts';
import { devShot } from '../screens/pairing/devShot.ts';

export type Resumed = {
  /** The account signed in last time; null when not signed in or the keychain cannot be read */
  account: Promise<SavedAccount | null>;
  /** Registering the phone, connecting to PCs, and registering push and the Dynamic Island are all done (completes immediately when not signed in) */
  started: Promise<void>;
};

let pending: Resumed | null = null;

// After the rename the keychain service changed from pocketpane.* to couchship.* (keychainRename.ts); migrate once before reading.
let migrated: Promise<unknown> | null = null;
function migrateOnce(): Promise<unknown> {
  migrated ??= migrateKeychain({
    get: async (service) => {
      const r = await Keychain.getGenericPassword({ service });
      return r ? { username: r.username, password: r.password } : null;
    },
    set: async (service, v) => {
      await Keychain.setGenericPassword(v.username, v.password, { service, accessible: Keychain.ACCESSIBLE.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY });
    },
    reset: async (service) => {
      await Keychain.resetGenericPassword({ service });
    },
  }).catch(() => []);
  return migrated;
}

function doResume(): Resumed {
  let done: () => void = () => {};
  const started = new Promise<void>((r) => {
    done = r;
  });
  const account = (async () => {
    try {
      await migrateOnce();
      // Self-hosted server: switch the address first, then restore the sign-in
      const server = (await loadSavedServer()) ?? (__DEV__ ? devShot()?.server : undefined);
      if (server) setApiBase(server);
      const saved = await loadSaved();
      if (!saved) {
        done();
        return null;
      }
      // Signed in: register the phone (idempotent), connect to the relay if PCs are connected; re-register the push token if notifications were ever opened
      void boot()
        .then(() => Promise.all([startPush(), startLiveActivity()]))
        .catch(() => {})
        .finally(done);
      return saved.account;
    } catch {
      // If the keychain cannot be read, treat it as signed out and do not block startup.
      done();
      return null;
    }
  })();
  return { account, started };
}

/** For the background task: take the same one if a restore is already in progress. */
export function resumeSavedSession(): Resumed {
  if (!pending) pending = doResume();
  return pending;
}

/** For when the UI mounts: continue with what the background task already started, and clear it (when mounted again later, e.g. after sign-out and sign-in, restore afresh as usual). */
export function takeResumedSession(): Resumed {
  const r = pending ?? doResume();
  pending = null;
  return r;
}
