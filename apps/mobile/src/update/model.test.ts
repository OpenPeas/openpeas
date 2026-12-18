// Forced update: if the server-configured min_app_version is higher than this version, the whole page is blocked.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { compareVersions, isOutdated, storeUrl, PLAY_URL, FALLBACK_URL } from './model.ts';

test('FU-1 versions compare segment by segment as numbers: 1.10.0 is newer than 1.9.9; with different segment counts missing ones count as 0; leading and trailing spaces and a v prefix are accepted', () => {
  assert.equal(compareVersions('1.0.0', '1.0.0'), 0);
  assert.equal(compareVersions('1.10.0', '1.9.9'), 1);
  assert.equal(compareVersions('1.0', '1.0.1'), -1);
  assert.equal(compareVersions('2', '1.99.99'), 1);
  assert.equal(compareVersions(' v1.2.0 ', '1.2'), 0);
  assert.equal(compareVersions('1.2.0-beta', '1.2.0'), 0, 'only numeric segments count');
});

test('FU-2 block only when below the minimum version of this platform; a missing field, no entry for this platform, or a malformed value does not block', () => {
  const cfg = (m: unknown) => ({ min_app_version: m }) as any;
  assert.equal(isOutdated(cfg({ ios: '1.1.0', android: '1.0.0' }), 'ios', '1.0.0'), true);
  assert.equal(isOutdated(cfg({ ios: '1.1.0', android: '1.0.0' }), 'android', '1.0.0'), false);
  assert.equal(isOutdated(cfg({ ios: '1.0.0' }), 'ios', '1.0.0'), false, 'equal does not block');
  assert.equal(isOutdated(cfg({ ios: '0.9' }), 'ios', '1.0.0'), false);
  assert.equal(isOutdated(cfg({ mac: '9.0.0' }), 'ios', '1.0.0'), false, 'only this platform counts');
  assert.equal(isOutdated({} as any, 'ios', '1.0.0'), false, 'a missing field does not block');
  assert.equal(isOutdated(null, 'ios', '1.0.0'), false, 'not being able to fetch the server config does not block');
  assert.equal(isOutdated(cfg({ ios: 'abc' }), 'ios', '1.0.0'), false, 'malformed does not block');
  assert.equal(isOutdated(cfg({ ios: 3 }), 'ios', '1.0.0'), false);
  assert.equal(isOutdated(cfg('1.2.0'), 'ios', '1.0.0'), false);
  assert.equal(isOutdated(cfg({ ios: '1.1.0' }), 'ios', ''), false, 'not being able to get its own version does not block');
});

test('FU-3 where to update: use the https download address for this platform if the server config gives one; otherwise Android goes to Google Play and iOS to the website download page', () => {
  assert.equal(storeUrl({ downloads: { ios: 'https://apps.apple.com/app/id1' } } as any, 'ios'), 'https://apps.apple.com/app/id1');
  assert.equal(storeUrl({ downloads: { ios: 'http://x' } } as any, 'ios'), FALLBACK_URL, 'not https, so not used');
  assert.equal(storeUrl(null, 'android'), PLAY_URL);
  assert.equal(PLAY_URL, 'https://play.google.com/store/apps/details?id=com.contrarian.couchship');
  assert.equal(storeUrl({ downloads: {} } as any, 'ios'), FALLBACK_URL);
  assert.equal(FALLBACK_URL, 'https://openpeas.com/download');
});

test('the forced-update page text exists in all six languages', () => {
  const here = path.dirname(new URL(import.meta.url).pathname);
  const load = (l: string) => JSON.parse(readFileSync(path.resolve(here, `../i18n/locales/${l}.json`), 'utf8'));
  const zh = load('zh-CN');
  for (const l of ['en', 'ja', 'ko', 'fr', 'es']) for (const k of Object.keys(zh.update)) assert.equal(typeof load(l).update?.[k], 'string', `${l} missing update.${k}`);
});
