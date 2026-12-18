// "Me > About" and "Open-source licenses".
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { COMPANY, CONTACT_EMAIL, COPYRIGHT, SITE_LABEL, contactUrl, helpUrl, licenseRows, siteUrl, versionText, type LicenseFile } from './aboutModel.ts';
import { bareVersion, licenseName, runtimeDeps, type NativeLib } from '../../../scripts/gen-licenses.ts';

const here = path.dirname(new URL(import.meta.url).pathname);
const load = (l: string) => JSON.parse(readFileSync(path.resolve(here, `../../i18n/locales/${l}.json`), 'utf8'));
const zh = load('zh-CN');
const en = load('en');
const tr = (key: string, opts: Record<string, unknown> = {}) => {
  const v = key.split('.').reduce((o: any, k) => o?.[k], en);
  if (typeof v !== 'string') throw new Error(`missing copy ${key}`);
  return v.replace(/\{\{(\w+)\}\}/g, (_: string, k: string) => String(opts[k]));
};

test('AB-1 version text is "Version 1.0.0 (1)"; with no build number only the version', () => {
  assert.equal(versionText('1.0.0', '1', tr), 'Version 1.0.0 (1)');
  assert.equal(versionText('1.0.0', '', tr), 'Version 1.0.0');
});

test('AB-2 help links to the website FAQ (Chinese goes to /zh); contact us uses hello@', () => {
  assert.equal(helpUrl('zh-CN'), 'https://openpeas.com/zh/faq');
  assert.equal(helpUrl('ja'), 'https://openpeas.com/faq');
  assert.equal(CONTACT_EMAIL, 'hello@openpeas.com');
  assert.equal(contactUrl(), 'mailto:hello@openpeas.com');
});

test('AB-5 official website links to the site home (Chinese goes to /zh); company name matches the site footer exactly', () => {
  assert.equal(siteUrl('zh-CN'), 'https://openpeas.com/zh/');
  assert.equal(siteUrl('en'), 'https://openpeas.com/');
  assert.equal(SITE_LABEL, 'openpeas.com');
  // The website generator script is not in the public repo: without that file this check is skipped
  const sitePy = path.resolve(here, '../../../../../assets/mockups/website/tools/build_site.py');
  // In the internal repo (scripts/ci-local.sh sets COUCHSHIP_INTERNAL) a missing file is an error
  if (process.env.COUCHSHIP_INTERNAL) assert.ok(existsSync(sitePy), 'build_site.py is missing or was renamed');
  if (existsSync(sitePy)) assert.equal(readFileSync(sitePy, 'utf8').match(/^COMPANY = '([^']+)'/m)?.[1], COMPANY);
  assert.equal(COPYRIGHT, '© 2026 Contrarian Algorithms LLC');
  for (const l of ['zh-CN', 'en', 'ja', 'ko', 'fr', 'es']) assert.equal(typeof load(l).about.website, 'string', l);
});

test('AB-3 generator script: collect runtime dependencies layer by layer from the lock file, strip peer dependencies from versions, skip dev dependencies', () => {
  const lock = {
    importers: { 'apps/mobile': { dependencies: { a: { version: '1.0.0(react@19.1.1)' } }, devDependencies: { dev: { version: '9.0.0' } } } },
    snapshots: {
      'a@1.0.0(react@19.1.1)': { dependencies: { b: '2.0.0' }, optionalDependencies: { c: '3.0.0' } },
      'b@2.0.0': { dependencies: { a: '1.0.0(react@19.1.1)' } },
      'c@3.0.0': {},
      'dev@9.0.0': {},
    },
  };
  assert.deepEqual([...runtimeDeps(lock).keys()].sort(), ['a@1.0.0', 'b@2.0.0', 'c@3.0.0']);
  assert.equal(bareVersion('7.21.0(c5475ec366b7a0adad76f3c01596a00d)'), '7.21.0');
  assert.equal(licenseName({ license: 'MIT' }), 'MIT');
  assert.equal(licenseName({ license: { type: 'BSD' } }), 'BSD');
  assert.equal(licenseName({ licenses: [{ type: 'MIT' }, { type: 'Apache-2.0' }] }), 'MIT OR Apache-2.0');
  assert.equal(licenseName({}), 'UNKNOWN');
});

test('AB-4 committed list: all direct dependencies present, every package has a recognized license, full-text indexes match, no GPL in the client', () => {
  const file = JSON.parse(readFileSync(path.resolve(here, 'licenses.json'), 'utf8'));
  const pkg = JSON.parse(readFileSync(path.resolve(here, '../../../package.json'), 'utf8'));
  const names = new Set(file.packages.map((p: any) => p.name));
  for (const d of Object.keys(pkg.dependencies)) assert.ok(names.has(d), `list is missing ${d}, rerun gen-licenses.ts`);
  for (const p of file.packages) {
    assert.notEqual(p.license, 'UNKNOWN', `${p.name} has no recognized license`);
    assert.doesNotMatch(p.license, /(^|[^L])GPL/, `${p.name} is ${p.license}`);
    if (p.text !== null) assert.equal(typeof file.texts[p.text], 'string');
  }
  const rows = licenseRows(file);
  assert.equal(rows.length, file.packages.length);
  assert.ok(rows.every((r) => r.title.includes(' ')), 'each row is "name version"');
});

test('AB-6 native libraries built into the app are all in the list with matching versions: Podfile.lock entries not coming with an npm package, ones written directly in Android build.gradle, SQLCipher inside op-sqlite', () => {
  const read = (p: string) => readFileSync(path.resolve(here, '../../..', p), 'utf8');
  const file = JSON.parse(readFileSync(path.resolve(here, 'licenses.json'), 'utf8')) as LicenseFile;
  const native = JSON.parse(read('scripts/native-licenses.json')) as NativeLib[];
  for (const n of native) assert.ok(file.packages.some((p) => p.name === n.name && p.version === n.version && p.license === n.license), `${n.name} is not in licenses.json, rerun gen-licenses.ts`);
  const lock = read('ios/Podfile.lock');
  // Ones that come with an npm package (:path: pointing at that package in node_modules) already have that package in the list; the others must be recorded by hand
  const fromNpm = new Set([...lock.split('EXTERNAL SOURCES:')[1].matchAll(/^ {2}"?([^\s":]+)"?:\n {4}:path: /gm)].map((m) => m[1]));
  const pods = new Map([...lock.split('PODS:')[1].split('\nDEPENDENCIES:')[0].matchAll(/^ {2}- "?([^\s"(/]+)(?:\/[^\s"]+)? \(([^)]+)\)/gm)].map((m) => [m[1], m[2]]));
  const own = [...pods].filter(([n]) => !fromNpm.has(n));
  assert.ok(own.length >= 9 && own.some(([n]) => n === 'OpenSSL-Universal'), 'could not read Podfile.lock');
  for (const [n, v] of own) assert.equal(native.find((x) => x.pod === n)?.version, v, `${n} ${v}`);
  const gradle = [...read('android/app/build.gradle').matchAll(/implementation\((?:platform\()?"([^":]+:[^":]+)(?::([^"]+))?"/g)].filter((m) => !m[1].startsWith('com.facebook.react:'));
  assert.ok(gradle.length >= 8);
  for (const [, id, v] of gradle) {
    const n = native.find((x) => x.gradle?.includes(id));
    assert.ok(n, `missing ${id}`);
    if (v) assert.equal(n.version, v, id);
  }
  // op-sqlite enables SQLCipher: the version is in the source it bundles (only right once dependencies are installed)
  const c = path.resolve(here, '../../../../../node_modules/@op-engineering/op-sqlite/cpp/sqlcipher/sqlite3.c');
  if (existsSync(c)) assert.equal(readFileSync(c, 'utf8').match(/#define CIPHER_VERSION_NUMBER (\S+)/)?.[1], native.find((x) => x.name === 'SQLCipher')?.version);
});

test('about-page copy exists in all six languages', () => {
  for (const l of ['en', 'ja', 'ko', 'fr', 'es']) {
    const d = load(l);
    for (const k of Object.keys(zh.about)) assert.equal(typeof d.about?.[k], 'string', `${l} is missing about.${k}`);
  }
});
