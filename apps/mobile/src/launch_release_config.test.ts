// Hard release-build config: production URL, bundle ids, version, minimum OS, Info.plist permission strings, background push, encryption declaration.
// Reads project files only, no compilation.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync, readdirSync, statSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';

const here = path.dirname(new URL(import.meta.url).pathname);
const APP = path.resolve(here, '..');
const read = (p: string) => readFileSync(path.join(APP, p), 'utf8');
const pbx = read('ios/CouchShip.xcodeproj/project.pbxproj');
const gradle = read('android/app/build.gradle');
const rootGradle = read('android/build.gradle');
/** Read a plist. Info.plist is preprocessed (INFOPLIST_PREPROCESS; `#ifdef CS_DEBUG` is Debug only): strip the CS_DEBUG blocks as the release build does, then read. */
function plist(p: string): Record<string, any> {
  const lines = readFileSync(path.join(APP, p), 'utf8').split('\n');
  const out: string[] = [];
  let skip = 0;
  for (const l of lines) {
    if (/^#ifdef CS_DEBUG\b/.test(l)) skip++;
    else if (/^#endif\b/.test(l) && skip) skip--;
    else if (!skip) out.push(l);
  }
  return JSON.parse(execFileSync('plutil', ['-convert', 'json', '-o', '-', '-'], { input: out.join('\n'), encoding: 'utf8' }));
}
const isMac = process.platform === 'darwin';
const all = (re: RegExp) => [...pbx.matchAll(re)].map((m) => m[1].replace(/"/g, ''));

test('RC1 release build (__DEV__ is false) talks to the official account service https://api.couchship.com', async () => {
  (globalThis as any).__DEV__ = false;
  const { OFFICIAL_BASE } = await import('./services/api.ts');
  assert.equal(OFFICIAL_BASE, 'https://api.couchship.com');
});

test('RC2 bundle id: iOS main app com.contrarian.couchship, Live Activity .liveactivity; Android applicationId and namespace match', () => {
  const ids = new Set(all(/PRODUCT_BUNDLE_IDENTIFIER = ([^;]+);/g));
  assert.deepEqual([...ids].sort(), ['com.contrarian.couchship', 'com.contrarian.couchship.liveactivity']);
  assert.match(gradle, /applicationId "com\.contrarian\.couchship"/);
  assert.match(gradle, /namespace "com\.contrarian\.couchship"/);
});

test('RC3 version: same for every iOS target and matches version.json, Android reads version.json; build number goes up by 1 per upload, version.json is the source of truth (first update after 1.0.0 passed review is 1.1.0; the reopen after 1.1.0 passed that does not repeat that is 1.1.1)', () => {
  // Android reads apps/mobile/version.json (build.gradle: version -> versionName, build -> versionCode)
  const v = JSON.parse(read('version.json'));
  assert.deepEqual(Object.keys(v), ['version', 'build']);
  assert.match(v.version, /^\d+\.\d+\.\d+$/, 'Apple and the server only accept three numeric parts');
  assert.deepEqual([...new Set(all(/MARKETING_VERSION = ([^;]+);/g))], [v.version]);
  assert.deepEqual([...new Set(all(/CURRENT_PROJECT_VERSION = ([^;]+);/g))], ['1']);
  assert.ok(Number.isInteger(v.build) && v.build >= 62, '1.2.0 (OpenPeas rename) started at 46 and its train closed after 61; 1.2.1 starts at 62; it can only go up');
  assert.match(gradle, /versionName appVersion\.version/);
  assert.match(gradle, /versionCode appVersion\.build/);
});

test('RC4 minimum OS: main app iOS 15.1, Live Activity extension 17.2; Android minSdk 26 (8.0)', () => {
  assert.deepEqual([...new Set(all(/IPHONEOS_DEPLOYMENT_TARGET = ([^;]+);/g))].sort(), ['15.1', '17.2']);
  assert.match(rootGradle, /minSdkVersion = 26\b/);
  assert.match(read('ios/Podfile'), /platform :ios, (min_ios_version_supported|'15\.1')/);
});

test('RC5 Info.plist: every permission string in use is non-empty, no empty strings for unused ones (location); push wakes the app; encryption declaration is accurate', { skip: !isMac && 'needs plutil on macOS' }, () => {
  const p = plist('ios/CouchShip/Info.plist');
  for (const [k, v] of Object.entries(p)) if (/^NS\w+UsageDescription$/.test(k)) assert.ok(String(v).trim().length > 0, `${k} is empty`);
  assert.ok(!('NSLocationWhenInUseUsageDescription' in p), 'no location use, so there should be no location description');
  assert.ok(Array.isArray(p.UIBackgroundModes) && p.UIBackgroundModes.includes('remote-notification'), 'UIBackgroundModes must include remote-notification');
  // Periodic background fetch (PPBackground.swift): the identifier must match the one registered in code, otherwise the system crashes the app at launch
  assert.ok(p.UIBackgroundModes.includes('fetch'), 'UIBackgroundModes must include fetch');
  const id = /refreshId = "([^"]+)"/.exec(readFileSync(path.join(APP, 'ios/CouchShip/PPBackground.swift'), 'utf8'))?.[1];
  assert.deepEqual(p.BGTaskSchedulerPermittedIdentifiers, [id]);
  // Encryption declaration: answer NO as Apple prompts in the questionnaire so uploads skip the questionnaire; once an export compliance code is obtained, switch to YES and include the code
  assert.equal(p.ITSAppUsesNonExemptEncryption, false, 'declare NO (standard algorithms, not distributed in France)');
  if (p.ITSAppUsesNonExemptEncryption === true) assert.ok(p.ITSEncryptionExportComplianceCode, 'declaring YES requires an export compliance code');
  assert.equal(p.CFBundleDisplayName, 'OpenPeas');
});

test('RC6 entitlements: push (aps-environment), Sign in with Apple, App Group, associated domains webcredentials and applinks', { skip: !isMac && 'needs plutil on macOS' }, () => {
  const e = plist('ios/CouchShip/CouchShip.entitlements');
  assert.ok(e['aps-environment'], 'missing aps-environment');
  assert.deepEqual(e['com.apple.developer.applesignin'], ['Default']);
  assert.ok(e['com.apple.security.application-groups']?.includes('group.com.contrarian.couchship'));
  const ad: string[] = e['com.apple.developer.associated-domains'] ?? [];
  assert.ok(ad.includes('webcredentials:couchship.com'), 'missing webcredentials:couchship.com');
  assert.ok(ad.includes('applinks:couchship.com'), 'missing applinks:couchship.com');
  assert.ok(ad.includes('applinks:openpeas.com'), 'missing applinks:openpeas.com');
});

test('RC7 privacy manifest PrivacyInfo.xcprivacy exists and does not track; InfoPlist.strings exists in all six languages', { skip: !isMac && 'needs plutil on macOS' }, () => {
  const pi = plist('ios/CouchShip/PrivacyInfo.xcprivacy');
  assert.equal(pi.NSPrivacyTracking, false);
  assert.deepEqual(pi.NSPrivacyTrackingDomains ?? [], []);
  for (const l of ['en', 'zh-Hans', 'ja', 'ko', 'fr', 'es']) assert.ok(existsSync(path.join(APP, `ios/CouchShip/${l}.lproj/InfoPlist.strings`)), `${l} has no InfoPlist.strings`);
});

test('RC8 the user-visible name is CouchShip: app.json, Android app_name', () => {
  const app = JSON.parse(read('app.json'));
  assert.equal(app.displayName, 'CouchShip');
  assert.match(read('android/app/src/main/res/values/strings.xml'), /<string name="app_name">CouchShip<\/string>/);
});

test('RC9 Android AndroidManifest requests the camera permission (QR scan, photos; the manifest bundled with vision-camera is empty)', () => {
  assert.match(read('android/app/src/main/AndroidManifest.xml'), /android\.permission\.CAMERA/);
  assert.match(read('android/app/src/main/AndroidManifest.xml'), /android\.permission\.RECORD_AUDIO/, 'voice input needs RECORD_AUDIO');
});

test('RC10 Android release is not signed with the debug key (reads the upload key from keystore.properties)', () => {
  const release = gradle.slice(gradle.indexOf('buildTypes'));
  const block = release.slice(release.indexOf('release {'), release.indexOf('}', release.indexOf('release {')));
  assert.doesNotMatch(block, /signingConfigs\.debug/);
});

test('RC11 the release Info.plist does not allow local cleartext networking (NSAllowsLocalNetworking is Debug only)', { skip: !isMac && 'needs plutil on macOS' }, () => {
  const p = plist('ios/CouchShip/Info.plist');
  assert.equal(p.NSAppTransportSecurity?.NSAllowsArbitraryLoads, false);
  assert.ok(!p.NSAppTransportSecurity?.NSAllowsLocalNetworking, 'release still allows local cleartext networking');
});

// ---- Hard store requirements that can be checked in the project ----
const manifest = read('android/app/src/main/AndroidManifest.xml');
const LPROJ = ['en', 'zh-Hans', 'ja', 'ko', 'fr', 'es'];

test('RC12 main app and extensions all have TARGETED_DEVICE_FAMILY "1,2" (iPhone + iPad)', () => {
  const fam = all(/TARGETED_DEVICE_FAMILY = ([^;]+);/g);
  assert.ok(fam.length >= 4, `found only ${fam.length}`);
  assert.deepEqual([...new Set(fam)], ['1,2']);
});

test('RC13 iPad supports all four orientations and does not set UIRequiresFullScreen; Live Activity NSSupportsLiveActivities; arm64 only', { skip: !isMac && 'needs plutil on macOS' }, () => {
  const p = plist('ios/CouchShip/Info.plist');
  assert.deepEqual([...p['UISupportedInterfaceOrientations~ipad']].sort(), ['UIInterfaceOrientationLandscapeLeft', 'UIInterfaceOrientationLandscapeRight', 'UIInterfaceOrientationPortrait', 'UIInterfaceOrientationPortraitUpsideDown']);
  assert.ok(!p.UIRequiresFullScreen);
  assert.equal(p.NSSupportsLiveActivities, true);
  assert.deepEqual(p.UIRequiredDeviceCapabilities, ['arm64']);
});

test('RC14 camera and microphone descriptions exist in all six languages; photo library description is required too (the picker uses PHPicker with no prompt, but the component carries photo-library code, and without it the build is rejected with 90683); no location', { skip: !isMac && 'needs plutil on macOS' }, () => {
  const p = plist('ios/CouchShip/Info.plist');
  assert.ok(!('NSLocationWhenInUseUsageDescription' in p), 'still carries a location description');
  assert.match(read('ios/Podfile'), /^\$VCEnableLocation = false$/m, 'location code in the camera component is not disabled');
  assert.ok(p.NSPhotoLibraryUsageDescription?.length > 10, 'missing photo library purpose string');
  for (const l of LPROJ) {
    const s = read(`ios/CouchShip/${l}.lproj/InfoPlist.strings`);
    for (const k of ['NSCameraUsageDescription', 'NSMicrophoneUsageDescription', 'NSPhotoLibraryUsageDescription']) assert.match(s, new RegExp(`"${k}"\\s*=\\s*"[^"]{10,}"`), `${l} is missing ${k}`);
  }
});

test('RC15 the user-visible name and permission descriptions do not mention Claude or Anthropic', () => {
  const texts = [read('app.json'), read('android/app/src/main/res/values/strings.xml'), ...LPROJ.map((l) => read(`ios/CouchShip/${l}.lproj/InfoPlist.strings`))];
  for (const t of texts) assert.doesNotMatch(t.replace(/\/\*[\s\S]*?\*\//g, ''), /claude|anthropic/i);
});

test('RC16 app icon is 1024×1024, RGB with no transparency', () => {
  const png = readFileSync(path.join(APP, 'ios/CouchShip/Images.xcassets/AppIcon.appiconset/AppIcon-1024.png'));
  assert.equal(png.readUInt32BE(16), 1024);
  assert.equal(png.readUInt32BE(20), 1024);
  assert.equal(png[25], 2, 'PNG color type is not 2 (RGB); it has an alpha channel');
});

test('RC17 privacy manifest declares the four API categories that need reasons (file timestamps, boot time, UserDefaults, disk space)', { skip: !isMac && 'needs plutil on macOS' }, () => {
  const pi = plist('ios/CouchShip/PrivacyInfo.xcprivacy');
  const cats = (pi.NSPrivacyAccessedAPITypes ?? []).map((x: any) => x.NSPrivacyAccessedAPIType);
  for (const c of ['FileTimestamp', 'SystemBootTime', 'UserDefaults', 'DiskSpace']) assert.ok(cats.includes(`NSPrivacyAccessedAPICategory${c}`), c);
  assert.ok((pi.NSPrivacyCollectedDataTypes ?? []).length > 0, 'collected data types are empty (corresponds to the App Store privacy label)');
});

test('RC17b the data types collected in the privacy manifest match the store privacy label (A7 in the store forms): which types, linked to the user or not, none used for tracking', { skip: !isMac && 'needs plutil on macOS' }, () => {
  const forms = path.join(APP, '../../docs/ops/store-forms.md');
  // Store materials are not in the public repo: skip the comparison there
  if (process.env.COUCHSHIP_INTERNAL) assert.ok(existsSync(forms), 'store-forms.md is missing or renamed');
  if (!existsSync(forms)) return;
  const APPLE: Record<string, string> = { 'Email Address': 'EmailAddress', Name: 'Name', Contacts: 'Contacts', 'User ID': 'UserID', 'Device ID': 'DeviceID', 'Audio Data': 'AudioData', 'Photos or Videos': 'PhotosorVideos', 'Emails or Text Messages': 'EmailsOrTextMessages', 'Other User Content': 'OtherUserContent' };
  const a7 = readFileSync(forms, 'utf8').split('### A7')[1].split('### A8')[0];
  const label = a7.split('\n').filter((l) => l.startsWith('|')).map((l) => l.split('|').map((x) => x.trim())).filter((c) => /^(\*\*)?收(?!不收)/.test(c[2] ?? '')); // zh-ok: parses the internal (Chinese) store-forms doc; skipped when the doc is absent
  const want = label.map((c) => {
    const type = c[1].split('›').pop()!.trim();
    assert.ok(APPLE[type], `"${type}" in A7 has no Apple spelling; add it to this table`);
    return `${APPLE[type]} ${/Yes/.test(c[4])} ${/Yes/.test(c[5])}`;
  });
  assert.ok(want.length >= 9);
  const got = plist('ios/CouchShip/PrivacyInfo.xcprivacy').NSPrivacyCollectedDataTypes.map((x: any) => `${x.NSPrivacyCollectedDataType.replace('NSPrivacyCollectedDataType', '')} ${x.NSPrivacyCollectedDataTypeLinked} ${x.NSPrivacyCollectedDataTypeTracking}`);
  assert.deepEqual([...got].sort(), [...want].sort());
});

test('RC18 data safety: allowBackup=false; no exact alarms, full-screen notifications, or foreground services; release does not allow cleartext http', () => {
  assert.match(manifest, /android:allowBackup="false"/);
  for (const p of ['USE_EXACT_ALARM', 'SCHEDULE_EXACT_ALARM', 'USE_FULL_SCREEN_INTENT', 'FOREGROUND_SERVICE']) assert.ok(!new RegExp(`uses-permission[^>]*${p}`).test(manifest), p);
  assert.match(manifest, /android:usesCleartextTraffic="\$\{usesCleartextTraffic\}"/);
  assert.doesNotMatch(gradle, /usesCleartextTraffic\s*[:=]\s*"?true"?[^\n]*release/i);
});

test('RC19 targetSdk 36; build includes arm64-v8a', () => {
  assert.match(rootGradle, /targetSdkVersion = 36\b/);
  assert.match(read('android/gradle.properties'), /^reactNativeArchitectures=.*arm64-v8a/m);
});

test('RC20 in-app language locales_config has six (en, zh-CN, ja, ko, fr, es)', () => {
  const x = read('android/app/src/main/res/xml/locales_config.xml');
  assert.deepEqual([...x.matchAll(/android:name="([^"]+)"/g)].map((m) => m[1]).sort(), ['en', 'es', 'fr', 'ja', 'ko', 'zh-CN']);
  assert.match(manifest, /<application[^>]*android:localeConfig="@xml\/locales_config"/s);
});

test('RC21 age rating: no analytics, ads, or tracking libraries', () => {
  const pkg = JSON.parse(read('package.json'));
  const deps = Object.keys({ ...pkg.dependencies, ...pkg.devDependencies });
  assert.deepEqual(deps.filter((d) => /analytics|firebase-analytics|sentry|amplitude|mixpanel|segment|appsflyer|adjust|admob|ads\b|facebook/i.test(d)), []);
});

function srcFiles(d: string, out: string[] = []): string[] {
  for (const n of readdirSync(d)) {
    const p = path.join(d, n);
    if (statSync(p).isDirectory()) srcFiles(p, out);
    else if (/\.tsx?$/.test(p) && !/\.test\.ts$/.test(p)) out.push(p);
  }
  return out;
}

// Since 2026-12-07 the modes follow Claude Code's five official ones (including Accept edits, Bypass permissions),
// so these two official mode names are no longer red lines; the CLI switch that skips confirmation must still not appear.
test('RC22 the phone code does not connect to Anthropic or touch Claude login; no switch that skips all confirmations', () => {
  const bad: string[] = [];
  for (const f of srcFiles(here)) {
    const s = readFileSync(f, 'utf8').replace(/\/\/.*$|\/\*[\s\S]*?\*\//gm, '');
    if (/anthropic\.com|claude\.ai\/|api\.claude|\.claude\/\.credentials|ANTHROPIC_API_KEY/i.test(s)) bad.push(`${path.relative(here, f)} connects to Anthropic or touches login`);
    if (/dangerously-skip|dangerouslySkip/.test(s)) bad.push(`${path.relative(here, f)} has a confirmation-skipping mode`);
  }
  assert.deepEqual(bad, []);
});

// ---- Added after review ----
test('RC23 Android app links accept couchship.com and www.couchship.com, /pair and /<lang>/pair with a language prefix (same as pairLink.ts and iOS universal links)', () => {
  const filters = [...manifest.matchAll(/<intent-filter[^>]*android:autoVerify="true"[^>]*>([\s\S]*?)<\/intent-filter>/g)].map((m) => m[1]).join('\n');
  const hosts = new Set([...filters.matchAll(/android:host="([^"]+)"/g)].map((m) => m[1]));
  assert.ok(hosts.has('couchship.com'), 'missing couchship.com');
  assert.ok(hosts.has('www.couchship.com'), 'does not accept www.couchship.com');
  const paths = [...filters.matchAll(/android:(path|pathPrefix|pathPattern|pathAdvancedPattern|pathSuffix)="([^"]+)"/g)].map((m) => m[2]);
  const okLang = paths.some((p) => /^\/?(\.\*|\*)/.test(p) || /\.\*\/pair|\[a-z/.test(p)) || paths.some((p) => p === '/zh/pair');
  assert.ok(okLang, `only accepts ${paths.join(', ')}, not language-prefixed paths such as /zh/pair`);
});

test('RC24 the website says "encryption lives in the app, nothing is downloaded from a server": no hot updates, no remote code delivery, no eval', () => {
  const pkg = JSON.parse(read('package.json'));
  const deps = Object.keys({ ...pkg.dependencies });
  assert.deepEqual(deps.filter((d) => /code-?push|expo-updates|react-native-ota|hot-?updater|revopush|stallion/i.test(d)), []);
  const bad: string[] = [];
  for (const f of srcFiles(here)) {
    const s = readFileSync(f, 'utf8').replace(/\/\/.*$|\/\*[\s\S]*?\*\//gm, '');
    if (/\beval\(|new Function\(|importScripts\(|\bloadBundle|jsBundleURL/.test(s)) bad.push(path.relative(here, f));
  }
  assert.deepEqual(bad, []);
  // The iOS release build reads from main.jsbundle, not from the network
  assert.match(read('ios/CouchShip/AppDelegate.swift'), /main", withExtension: "jsbundle"|forResource: "main"/);
});

test('RC25 privacy policy "recordings are not in phone cloud backups": the iOS recording directory is marked NSURLIsExcludedFromBackupKey; Android allowBackup=false', () => {
  assert.match(read('ios/CouchShip/PPVoice.m'), /setResourceValue:@YES forKey:NSURLIsExcludedFromBackupKey/);
  assert.match(manifest, /android:allowBackup="false"/);
});

const ALLOWED_PERMS = new Set([
  'android.permission.INTERNET', 'android.permission.POST_NOTIFICATIONS', 'android.permission.WAKE_LOCK', 'android.permission.RECORD_AUDIO',
  'android.permission.CAMERA', 'android.permission.USE_BIOMETRIC', 'android.permission.USE_FINGERPRINT', 'android.permission.ACCESS_NETWORK_STATE',
  'com.google.android.c2dm.permission.RECEIVE', 'com.google.android.finsky.permission.BIND_GET_INSTALL_REFERRER_SERVICE',
  'com.contrarian.couchship.DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION',
]);
const permsOf = (xml: string) => [...xml.matchAll(/<uses-permission(?:-sdk-23)?\b([^>]*)>/g)].filter((m) => !/tools:node="remove"/.test(m[1])).map((m) => /android:name="([^"]+)"/.exec(m[1])![1]);

test('RC26 permissions pulled in by dependency manifests that are not on the allowlist are all removed in the app manifest with tools:node="remove"', () => {
  const removed = new Set([...manifest.matchAll(/<uses-permission[^>]*android:name="([^"]+)"[^>]*tools:node="remove"/g)].map((m) => m[1]));
  const pkg = JSON.parse(read('package.json'));
  const bad: string[] = [];
  for (const d of Object.keys(pkg.dependencies)) {
    for (const p of [`../../node_modules/${d}/android/src/main/AndroidManifest.xml`, `../../node_modules/${d}/android/src/main/AndroidManifestNew.xml`]) {
      if (!existsSync(path.join(APP, p))) continue;
      for (const perm of permsOf(read(p))) if (!ALLOWED_PERMS.has(perm) && !removed.has(perm)) bad.push(`${d}: ${perm}`);
    }
  }
  assert.deepEqual(bad, []);
});

// The merged release manifest has to be built first (./gradlew :app:processReleaseMainManifest); CS_MERGED_MANIFEST can also point to one
const MERGED = process.env.CS_MERGED_MANIFEST ?? path.join(APP, 'android/app/build/intermediates/merged_manifest/release/processReleaseMainManifest/AndroidManifest.xml');
test('RC27 the merged release manifest has only allowlisted permissions (no storage, media, location, foreground service)', { skip: !existsSync(MERGED) && 'no merged release manifest: run ./gradlew :app:processReleaseMainManifest first, or set CS_MERGED_MANIFEST' }, () => {
  const perms = permsOf(readFileSync(MERGED, 'utf8'));
  assert.deepEqual(perms.filter((p) => !ALLOWED_PERMS.has(p)), []);
  assert.ok(perms.includes('android.permission.CAMERA') && perms.includes('android.permission.RECORD_AUDIO'));
});

test('RC28 all Android Kotlin package paths are under com.contrarian.couchship (rename step two)', () => {
  const root = path.join(APP, 'android/app/src/main/java');
  const kts = srcFilesExt(root, /\.(kt|java)$/);
  assert.ok(kts.length > 0);
  for (const f of kts) {
    assert.ok(path.relative(root, f).startsWith(path.join('com', 'contrarian', 'couchship')), `${f} is not under the new package path`);
    assert.match(readFileSync(f, 'utf8'), /^package com\.contrarian\.couchship(\.|$|\s)/m, `${f} has the wrong package`);
  }
});

function srcFilesExt(d: string, re: RegExp, out: string[] = []): string[] {
  for (const n of readdirSync(d)) {
    const p = path.join(d, n);
    if (statSync(p).isDirectory()) srcFilesExt(p, re, out);
    else if (re.test(p)) out.push(p);
  }
  return out;
}

test('RC29 iOS universal links accept both old and new sites, all with www (pairCodeFromLink in payload.ts accepts these four)', { skip: !isMac && 'needs plutil on macOS' }, () => {
  const ad: string[] = plist('ios/CouchShip/CouchShip.entitlements')['com.apple.developer.associated-domains'] ?? [];
  for (const d of ['openpeas.com', 'www.openpeas.com', 'couchship.com', 'www.couchship.com']) assert.ok(ad.includes(`applinks:${d}`), `missing ${d}, only have ${ad.join(', ')}`);
});

// ---- Added after review ----
// Store screenshots must be produced from captured images first. Once they exist, set CS_CHECK_STORE_ASSETS=1 to run this one
test('RC30 store screenshots: one set per language for all six languages: assets/app-store/screenshots/<lang>/, assets/play-store/<lang>/, and Play also needs a featured graphic', { skip: !process.env.CS_CHECK_STORE_ASSETS && 'store screenshots not made yet (set CS_CHECK_STORE_ASSETS=1 to run)' }, () => {
  const ROOT = path.resolve(APP, '../..');
  const langs = ['en', 'zh-Hans', 'ja', 'ko', 'fr', 'es'];
  const missing: string[] = [];
  for (const l of langs) {
    const as = ['app-store/screenshots/' + l, 'app-store/screenshots/' + l.replace('zh-Hans', 'zh-CN')].map((p) => path.join(ROOT, 'assets', p));
    if (!as.some((p) => existsSync(p) && readdirSync(p).length > 0)) missing.push(`App Store ${l}`);
    const gp = [l, l.replace('zh-Hans', 'zh-CN')].map((x) => path.join(ROOT, 'assets/play-store', x));
    if (!gp.some((p) => existsSync(p) && readdirSync(p).length > 0)) missing.push(`Google Play ${l}`);
  }
  assert.deepEqual(missing, []);
});

test('RC31 the release build has Sign in with Apple enabled: iOS build setting CS_APPLE_SIGN_IN=YES', () => {
  assert.match(pbx, /CS_APPLE_SIGN_IN = "?YES"?;/);
  assert.equal((pbx.match(/CS_APPLE_SIGN_IN = "?YES"?;/g) ?? []).length, 2, 'the main app needs it in both Debug and Release');
});

// The two Google client IDs exist only after a Google Cloud project is created. Once they exist, set CS_CHECK_GOOGLE_IDS=1 to run this one
test('RC31b the release build has the Google sign-in client IDs filled in (iOS CS_GOOGLE_IOS_CLIENT_ID, Android cs_google_server_client_id)', { skip: !process.env.CS_CHECK_GOOGLE_IDS && 'waiting for the Google Cloud project client IDs (set CS_CHECK_GOOGLE_IDS=1 to run)' }, () => {
  assert.match(pbx, /CS_GOOGLE_IOS_CLIENT_ID = "?[\w-]+\.apps\.googleusercontent\.com/);
  assert.match(read('android/app/src/main/res/values/couchship_config.xml'), /name="cs_google_server_client_id"[^>]*>[\w-]+\.apps\.googleusercontent\.com</);
});
