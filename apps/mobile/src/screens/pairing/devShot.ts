// For dev-build screenshots. Only exists in dev builds, on iOS:
// the launch argument -ppShot '<JSON>' makes these sign-in pages stop directly in a given state (error, verification code, countdown, self-hosted server, etc.),
// because Xcode 27 has no Simulator.app and simctl cannot tap the screen. In release builds it is always null.
import { Appearance, Platform, Settings } from 'react-native';

export type Shot = {
  /** Which page to stop on */
  screen?: 'login' | 'signup' | 'reset' | 'privacy';
  email?: string;
  password?: string;
  /** The red text under the card (an i18n key) and where to mark red */
  err?: string;
  errParams?: Record<string, string | number>;
  field?: 'password' | 'code';
  /** The code step: the digits already typed, how many seconds remain, whether it was voided */
  code?: string;
  left?: number;
  codeDead?: boolean;
  /** The line above the card: the email last signed in / after deleting the account */
  lastEmail?: string;
  deleted?: boolean;
  /** A computer brought by scanning a self-hosted server code */
  own?: { pcName: string; server: string };
  /** The sign-in methods from the server config (overrides what the fake account service gives) */
  methods?: string[];
  /** The server name (overrides the name in the server config) */
  serverName?: string;
  /** Dark (on this machine's iOS 27 simulator simctl ui appearance dark does not take effect, so the app sets the window dark itself, with the same effect as system dark) */
  dark?: boolean;
  /** The repository address (overrides REPO_URL in legal.ts, to see how it looks once the repository is public) */
  repo?: string;
  /** Force-update page: when the server config's min_app_version is this (for screenshots while the server does not yet have this field) */
  minVersion?: string;
  /** Move screen 1: pretend your own server has been unreachable for this many hours (people/moveFlow.ts) */
  moveDownSince?: number;
  /** Which account service to connect to in development (used when no self-hosted server was ever stored; for trying the move with two local dev-stacks) */
  server?: string;
};

let cached: Shot | null | undefined;

export function devShot(): Shot | null {
  if (cached !== undefined) return cached;
  cached = null;
  if (__DEV__ && Platform.OS === 'ios') {
    const v = Settings?.get?.('ppShot');
    if (typeof v === 'string' && v) {
      try {
        cached = JSON.parse(v) as Shot;
        if (cached?.dark) Appearance.setColorScheme('dark');
      } catch {
        cached = null;
      }
    }
  }
  return cached;
}
