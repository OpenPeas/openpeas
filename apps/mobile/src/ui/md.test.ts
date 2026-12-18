import { test } from 'node:test';
import assert from 'node:assert/strict';
import { inline, parse } from './md.ts';

const flat = (b: any) => b.spans.map((s: any) => s.text).join('');

test('bold, italic, code and links are laid out without exposing markers; links to local files and session ids keep only the name, web addresses are tappable', () => {
  assert.deepEqual(inline('**Mac**: new window [Notes list](#local_839885a0-f516) has already started.'), [{ bold: true, text: 'Mac' }, { text: ': new window ' }, { text: 'Notes list' }, { text: ' has already started.' }]);
  assert.deepEqual(inline('See [docs](https://couchship.com/a_(b)) and `npm test`'), [{ text: 'See ' }, { href: 'https://couchship.com/a_(b)', text: 'docs' }, { text: ' and ' }, { code: true, text: 'npm test' }]);
  assert.deepEqual(inline('*italic* and 2 * 3 * 4, a_b_c stays'), [{ italic: true, text: 'italic' }, { text: ' and 2 * 3 * 4, a_b_c stays' }]);
  assert.deepEqual(inline('`**not bold**`'), [{ code: true, text: '**not bold**' }]);
  assert.deepEqual(inline('**bold with `code` text**'), [{ bold: true, text: 'bold with ' }, { bold: true, code: true, text: 'code' }, { bold: true, text: ' text' }]);
  assert.deepEqual(inline('unclosed **bold'), [{ text: 'unclosed **bold' }], 'text being typed and not yet closed stays as is');
});

test('paragraphs, headings, lists, quotes, code blocks and rules each become a block', () => {
  const b = parse('Conclusion first.\nSecond line.\n\n## What was done\n- one\n  continues one\n  - nested\n2. two\n- [x] checked\n\n> quote\n> two lines\n\n```bash\nnpm test\n  indent kept\n```\n---\nend');
  assert.deepEqual(b.map((x) => x.kind), ['p', 'h', 'li', 'li', 'li', 'li', 'quote', 'code', 'hr', 'p']);
  assert.equal(flat(b[0]), 'Conclusion first.\nSecond line.');
  assert.equal(flat(b[2]), 'one\ncontinues one');
  assert.deepEqual([b[2], b[3], b[4]].map((x: any) => [x.depth, x.mark]), [[0, '•'], [1, '•'], [0, '2.']]);
  assert.equal(flat(b[5]), 'checked');
  assert.equal((b[7] as any).text, 'npm test\n  indent kept');
});

test('tables: each cell is laid out as usual; an unclosed code block loses no text', () => {
  const t = parse('| Page | Now |\n|---|:--:|\n| **Home** | a `x|y` |\n| Today | b |\n\nafter')[0] as any;
  assert.equal(t.kind, 'table');
  assert.deepEqual(t.rows.map((r: any) => r.map((c: any) => c.map((s: any) => s.text).join(''))), [['Home', 'a x|y'], ['Today', 'b']]);
  assert.deepEqual(parse('```\nstill typing'), [{ kind: 'code', text: 'still typing' }]);
  assert.deepEqual(parse('a | b is not a table').map((x) => x.kind), ['p']);
});
