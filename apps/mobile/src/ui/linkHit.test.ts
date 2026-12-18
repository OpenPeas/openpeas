// Tapping links inside in-place selectable text. All numbers are made up: a line is 24 high, the measured widths are fake.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { cutSpans, edgeOf, hit, linkBoxes, tapRanges } from './linkHit.ts';
import { parse } from './md.ts';

const spansOf = (src: string) => {
  const b = parse(src)[0];
  if (b.kind !== 'p') throw new Error('not a paragraph');
  return b.spans;
};

test('LH-1 which characters a tappable run covers: by default URL links are recognized, the same link split into several runs counts as one; non-URLs do not count; other tappable text supplies its own keyOf', () => {
  const s = spansOf('See[**Docs** and more](https://example.com/a), then [another](https://example.com/b). Edit [HomeRows.tsx](src/HomeRows.tsx)');
  assert.deepEqual(tapRanges(s), [
    { from: 3, to: 16, key: 'https://example.com/a', at: 1 },
    { from: 23, to: 30, key: 'https://example.com/b', at: 4 },
  ]);
  assert.deepEqual(tapRanges(spansOf('no links')), []);
  // e.g. "Run": a run carrying its own marker, which keyOf recognizes
  const run = [{ text: 'Go ' }, { text: 'npm test', code: true as const }, { text: ' ' }, { text: 'Run', run: 'c1' }];
  assert.deepEqual(tapRanges(run, (x: { run?: string }) => x.run), [{ from: 12, to: 15, key: 'c1', at: 3 }]);
});

test('LH-2 take only the first n characters, styles unchanged', () => {
  const s = spansOf('a **bold** z');
  assert.deepEqual(cutSpans(s, 3).map((x) => [x.text, !!x.bold]), [['a ', false], ['b', true]]);
  assert.deepEqual(cutSpans(s, 0), []);
  assert.equal(cutSpans(s, 99).map((x) => x.text).join(''), 'a bold z');
});

test('LH-3 link on one line: from its start to its end; across lines: first line to line end, whole middle lines, last line to the end', () => {
  const lines = [
    { x: 0, y: 0, width: 300, height: 24 },
    { x: 0, y: 24, width: 300, height: 24 },
    { x: 0, y: 48, width: 120, height: 24 },
  ];
  assert.deepEqual(edgeOf(lines), { line: 2, x: 120 });
  assert.deepEqual(edgeOf([]), { line: 0, x: 0 });
  const one = linkBoxes({ line: 0, x: 40 }, { line: 0, x: 90 }, lines.slice(0, 1));
  assert.ok(hit(one, { x: 60, y: 12 }));
  assert.ok(!hit(one, { x: 20, y: 12 }), 'text before the link does not open it');
  assert.ok(!hit(one, { x: 60, y: 30 }), 'a tap on the next line does not open it');
  const many = linkBoxes({ line: 0, x: 250 }, { line: 2, x: 60 }, lines);
  assert.ok(hit(many, { x: 280, y: 10 }));
  assert.ok(hit(many, { x: 5, y: 30 }), 'whole middle line');
  assert.ok(hit(many, { x: 50, y: 60 }));
  assert.ok(!hit(many, { x: 100, y: 60 }), 'last line, after the link');
  assert.ok(!hit(many, { x: 100, y: 10 }), 'first line, before the link');
  assert.deepEqual(linkBoxes({ line: 2, x: 0 }, { line: 1, x: 10 }, lines), [], 'do not open anything when the two wraps do not match');
});

test('LH-4 a link opens only on a tap in the selectable text box, not on release after a long-press selection; the copies used to measure links are invisible and do not take touches', () => {
  const sel = readFileSync(new URL('./Selectable.tsx', import.meta.url), 'utf8');
  assert.match(sel, /<TextInput[\s\S]*editable=\{false\}[\s\S]*multiline[\s\S]*scrollEnabled=\{false\}/, 'iPhone: non-editable multiline text box');
  assert.match(sel, /Date\.now\(\) - down\.current < TAP_MS/);
  assert.match(sel, /<Text selectable/, 'Android: the system own in-place selection');
  assert.match(sel, /pointerEvents="none"[\s\S]*opacity: 0/);
  assert.match(sel, /onSelectionChange=/, 'a non-editable text box sends no onFocus: remember the segment being selected via selection-range changes');
  assert.doesNotMatch(sel, /onFocus=/);
  assert.match(sel, /onPress=\{\(e\) => \{\s*letGo\(ref\.current\)/, 'release the selection of other segments only after the tap completes; releasing on press would drop the selection when a scroll starts from another segment');
  assert.doesNotMatch(sel, /onPressIn=\{\(\) => \{[^}]*letGo/);
  const card = readFileSync(new URL('../screens/pane/InWindowCard.tsx', import.meta.url), 'utf8');
  assert.match(card, /v\.asks \? <SelText/, 'on the conversation page, the title of an allow card can also be selected in place');
  assert.match(sel, /if \(Platform\.OS !== 'ios' \|\| lines \|\| writing\)/, 'a collapsed one showing only a few lines stays plain text with a trailing "…"; a segment still being written (streaming) is also plain text at first, since the text box height cannot keep up with the text changing');
  assert.match(sel, /!taps\.length \|\| writing\) return <SelText/, 'the segment still being written gets no link-measuring copies');
  const page = readFileSync(new URL('../screens/task/TaskDetailScreen.tsx', import.meta.url), 'utf8');
  assert.match(page, /<Markdown text=\{liveWords\} size=\{txt\.body\.fontSize\}[^>]* writing \/>/, 'the streaming segment: same font size as finished text, not selectable at first');
  assert.match(sel, /lineBreakStrategyIOS=\{lineBreakStrategyIOS\}[\s\S]*lineBreakStrategyIOS=\{lineBreakStrategyIOS\}/, 'both carry no-break-inside-word line breaking');
  assert.match(sel, /padding: 0, paddingTop: 0/, 'do not take the 5 points the multiline text box adds on top');
});
