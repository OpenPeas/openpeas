// A partially downloaded file leaves no remnant when the network drops.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fetchWhole } from './download.ts';

function disk(get: (files: Map<string, number>, to: string) => number) {
  const files = new Map<string, number>();
  return {
    files,
    fs: {
      mkdir: async () => {},
      get: async (to: string) => get(files, to),
      size: async (p: string) => files.get(p) ?? -1,
      move: async (a: string, b: string) => (files.set(b, files.get(a)!), files.delete(a)),
      unlink: async (p: string) => files.delete(p),
    },
  };
}
const O = { dir: '/c/vf_1', path: '/c/vf_1/shop.png', size: 10, id: 'vf_1' };

test('only a complete download gets the final name; offline, short, and server errors all clean up and are not treated as downloaded', async () => {
  const ok = disk((f, to) => (f.set(to, 10), 200));
  assert.equal(await fetchWhole(ok.fs, O), true);
  assert.deepEqual([...ok.files.keys()], [O.path]);
  const cases: ((f: Map<string, number>, to: string) => number)[] = [
    (f, to) => {
      f.set(to, 4);
      throw new Error('network');
    },
    (f, to) => (f.set(to, 4), 200),
    (f, to) => (f.set(to, 10), 404),
  ];
  for (const g of cases) {
    const d = disk(g);
    assert.equal(await fetchWhole(d.fs, O), false);
    assert.deepEqual([...d.files.keys()], []);
  }
});
