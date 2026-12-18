// Tapping "Allow" on the lock screen, with the keychain staying on this device only. Native code, checked by reading the source.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';

const here = path.dirname(new URL(import.meta.url).pathname);
const APP = path.resolve(here, '../..');
const read = (f: string) => readFileSync(path.join(APP, f), 'utf8');
const LA = 'android/app/src/main/java/com/contrarian/couchship/liveactivity';

test('NA-1 with the screen locked on Android, "Allow" on the ongoing notification does nothing: the receiver checks isKeyguardLocked itself (setAuthenticationRequired exists only from Android 12, minSdk is 24)', () => {
  const rx = read(`${LA}/LiveActivityReceiver.kt`).replace(/\/\/.*$/gm, '');
  const nt = read(`${LA}/LiveActivityNotification.kt`).replace(/\/\/.*$/gm, '');
  // The receiver either checks KeyguardManager itself or calls LiveActivityNotification.isLocked (which checks isKeyguardLocked); if locked it returns and does not answer
  const viaHelper = /if \(LiveActivityNotification\.isLocked\([^)]*\)\) \{[\s\S]*?return\s*\n\s*\}/.test(rx) && /fun isLocked\([^)]*\)[^=]*=\s*\n?\s*ctx\.getSystemService\(KeyguardManager::class\.java\)\?\.isKeyguardLocked/.test(nt);
  assert.ok(/isKeyguardLocked|isDeviceLocked/.test(rx) || viaHelper, 'LiveActivityReceiver does not check the lock screen: on Android 7-11, tapping "Allow" while locked would be let through');
  assert.ok(rx.indexOf('isLocked(') < rx.indexOf('LiveActivityModule.answer('), 'check the lock screen before answering');
});

test('NA-2 on the iOS lock screen, tapping "Allow" requires Face ID first (requiresAuthentication); while locked the card does not show the task name (see .privacy)', () => {
  assert.match(read('ios/CouchShipLiveActivity/PPAnswerIntent.swift'), /authenticationPolicy: IntentAuthenticationPolicy = \.requiresAuthentication/);
  const v = read('ios/CouchShipLiveActivity/LiveActivityViews.swift');
  assert.match(v, /redaction\.contains\(\.privacy\)/);
});

function walk(d: string, out: string[] = []): string[] {
  for (const n of readdirSync(d)) {
    const p = path.join(d, n);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.tsx?$/.test(p) && !/\.test\.ts$/.test(p)) out.push(p);
  }
  return out;
}

test('NA-3 privacy policy: every keychain write carries AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY (private key, login, trust list do not go to iCloud Keychain or follow backups)', () => {
  const bad: string[] = [];
  let n = 0;
  for (const f of walk(path.join(APP, 'src'))) {
    const s = readFileSync(f, 'utf8');
    const KC = /const KC = \{ accessible: Keychain\.ACCESSIBLE\.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY \}/.test(s);
    for (const m of s.matchAll(/Keychain\.(setGenericPassword|setInternetCredentials)\(([^;]*?)\);/gs)) {
      n++;
      const ok = /accessible: Keychain\.ACCESSIBLE\.\w+_THIS_DEVICE_ONLY/.test(m[2]) || (KC && /\.\.\.KC\b/.test(m[2]));
      if (!ok) bad.push(`${path.relative(APP, f)}:${s.slice(0, m.index).split('\n').length}`);
    }
  }
  assert.ok(n >= 8, `found only ${n} keychain writes; the regex may be broken`);
  assert.deepEqual(bad, []);
});

test('NA-4 Android sensitive screens (devices, computer list, 6-digit check) set FLAG_SECURE; the native module is registered', () => {
  assert.match(read('android/app/src/main/java/com/contrarian/couchship/secure/SecureScreenModule.kt'), /addFlags\(WindowManager\.LayoutParams\.FLAG_SECURE\)/);
  assert.match(read('android/app/src/main/java/com/contrarian/couchship/MainApplication.kt'), /add\(SecureScreenPackage\(\)\)/);
  for (const f of ['src/screens/pairing/DeviceScreen.tsx', 'src/screens/pairing/ComputersScreen.tsx', 'src/screens/pairing/PairingSheets.tsx']) assert.match(read(f), /useSecureScreen\(\)/, f);
});
