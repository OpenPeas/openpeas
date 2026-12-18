// Plurals: {{n}} is used as count; "key_one" or the original key is chosen per each language's rules
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import i18next from 'i18next';
import { withCount } from './plural.ts';

const here = path.dirname(new URL(import.meta.url).pathname);
const load = (f: string) => JSON.parse(readFileSync(path.resolve(here, `locales/${f}`), 'utf8'));

test('withCount: n as a number or digit-only string becomes count; objects that already have count or have no n are left alone', () => {
  assert.deepEqual(withCount({ n: 1 }), { n: 1, count: 1 });
  assert.deepEqual(withCount({ n: '3' }), { n: '3', count: 3 });
  assert.deepEqual(withCount({ n: '1,234' }), { n: '1,234' });
  assert.deepEqual(withCount({ n: 2, count: 5 }), { n: 2, count: 5 });
  assert.equal(withCount(undefined), undefined);
});

test('each language picks the right plural: English 1 singular, French 0 and 1 singular, Spanish 1 singular, Chinese no distinction', async () => {
  const i = i18next.createInstance();
  await i.init({
    lng: 'en',
    resources: Object.fromEntries(['en', 'fr', 'es', 'zh-CN'].map((l) => [l, { translation: load(`${l}.json`) }])),
    interpolation: { escapeValue: false },
  });
  const t = (lng: string, n: number) => i.getFixedT(lng)('pane.mergeFilesN', withCount({ n }));
  assert.equal(t('en', 1), '1 file changed');
  assert.equal(t('en', 0), '0 files changed');
  assert.equal(t('en', 2), '2 files changed');
  assert.equal(t('fr', 0), '0 fichier modifié');
  assert.equal(t('fr', 1), '1 fichier modifié');
  assert.equal(t('fr', 2), '2 fichiers modifiés');
  assert.equal(t('fr', 1000000), '1000000 fichiers modifiés');
  assert.equal(t('es', 1), '1 archivo cambiado');
  assert.equal(t('es', 0), '0 archivos cambiados');
  assert.equal(t('zh-CN', 1), load('zh-CN.json').pane.mergeFilesN.replace('{{n}}', '1'));
});
