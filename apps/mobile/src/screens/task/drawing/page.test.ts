// Images drawn by Claude: build the full page to show, estimate height, recognize messages the page sends back, which addresses are allowed. All content is made up.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { clampHeight, drawingPage, drawingState, estimateHeight, GUESS_HEIGHT, hasDeadButtons, heightKey, isSvg, knownHeight, linkForAsk, MAX_HEIGHT, mayLoad, readMessage, rememberHeight, webLink } from './page.ts';
import { DRAWING_SHELL } from './shell.gen.ts';

const SVG = '<svg width="100%" viewBox="0 0 680 340" role="img"><title>Two layouts</title><g class="c-blue"><rect x="40" y="40" width="200" height="44" rx="8"/><text class="th" x="140" y="62">A</text></g></svg>';
const HTML = '<div style="background:var(--surface-2);border:0.5px solid var(--border)"><i class="ti ti-plus"></i><button onclick="sendPrompt(\'Tell me about A\')">A ↗</button></div>';
const page = (code: string, more: Partial<Parameters<typeof drawingPage>[0]> = {}) => drawingPage({ code, dark: false, pageBg: '#F4F2EE', lang: 'zh-CN', ...more });

test('DP-1 full page: the content goes in unchanged inside that block, with our shell before and after', () => {
  const p = page(SVG);
  assert.ok(p.startsWith('<!doctype html>'));
  assert.ok(p.includes(`<div id="cs-drawing">${SVG}</div>`));
  assert.equal(p.split(SVG).length, 2, 'the content appears only once');
  // All six blanks are filled
  assert.equal(/\{\{[A-Z_]+\}\}/.test(p), false);
});

test('DP-2 light/dark follows the phone theme, the background is the conversation page background, and the language is carried (Han characters shared by CJK pick glyph variants by it)', () => {
  const light = page(HTML);
  assert.ok(light.includes('<html data-mode="light" class="" lang="zh-CN">'));
  assert.ok(light.includes(':root{--page-bg:#F4F2EE}'));
  const dark = page(HTML, { dark: true, pageBg: '#000000', lang: 'ja' });
  assert.ok(dark.includes('<html data-mode="dark" class="" lang="ja">'));
  assert.ok(dark.includes(':root{--page-bg:#000000}'));
});

test('DP-3 base styles are inside: variables, preset controls, SVG classes, nine colours', () => {
  const p = page(SVG);
  for (const need of ['--surface-0:', '--surface-2:', '--text-primary:', '--text-secondary:', '--text-muted:', '--border:', '--bg-neutral:', '--text-success:', '--radius: 8px', 'svg .th{', 'svg .ts{', 'svg .box{', 'svg .arr{', '.c-blue{', '.c-pink{', ':root[data-mode="dark"]{', 'input[type="range"]', '.sr-only{'])
    assert.ok(p.includes(need), `base styles must contain ${need}`);
});

test('DP-4 enclosed: only load from those public origins, nothing else; no embedding other pages, no form submission', () => {
  const csp = /<meta http-equiv="Content-Security-Policy" content="([^"]+)">/.exec(page(HTML))?.[1] ?? '';
  assert.ok(csp.startsWith("default-src 'none'"));
  const hosts = new Set(csp.match(/https:\/\/[a-z.]+/g));
  assert.deepEqual([...hosts].sort(), ['https://cdn.jsdelivr.net', 'https://cdnjs.cloudflare.com', 'https://esm.sh', 'https://fonts.googleapis.com', 'https://fonts.gstatic.com', 'https://unpkg.com']);
  // Scripts may run (charts rely on them), only from those four origins and the page itself
  assert.match(csp, /script-src 'unsafe-inline' 'unsafe-eval' https:\/\/cdnjs\.cloudflare\.com https:\/\/cdn\.jsdelivr\.net https:\/\/unpkg\.com https:\/\/esm\.sh;/);
  for (const need of ["frame-src 'none'", "object-src 'none'", "base-uri 'none'", "form-action 'none'"]) assert.ok(csp.includes(need), need);
  assert.equal(csp.includes('*'), false, 'no wildcard');
  // The policy is written before the content: a further one in the content can only be stricter, never looser
  const p = page(HTML);
  assert.ok(p.indexOf('Content-Security-Policy') < p.indexOf('id="cs-drawing"'));
});

test('DP-5 sendPrompt has a no-op: no error and no message sent; links and window.open are handed back; the measured height is sent back', () => {
  const p = page(HTML);
  assert.ok(p.includes("window.sendPrompt = function () { post({ type: 'prompt' }); };"));
  assert.ok(p.includes("window.openLink = function (u) { post({ type: 'link', url: String(u) }); };"));
  assert.ok(p.includes('window.open = function (u)'));
  assert.ok(p.includes("post({ type: 'height', height: h })"));
  assert.ok(p.includes('e.preventDefault();'));
  // These are all defined before the content: a script in the content calling them right away works too
  assert.ok(p.indexOf('window.sendPrompt') < p.indexOf('id="cs-drawing"'));
});

test('DP-6 our placeholder text inside the content is not replaced and cannot skew the page', () => {
  const sly = '<p>{{BODY}} {{MODE}} {{PAGE_BG}} $& $1 $`</p>';
  const p = page(sly, { dark: true });
  assert.ok(p.includes(`<div id="cs-drawing">${sly}</div>`), 'inside unchanged');
  assert.ok(p.includes('<html data-mode="dark"'));
});

test('DP-7 background colour or language not in the expected form: replaced by safe defaults, nothing else carried into the page', () => {
  const p = page(SVG, { pageBg: 'red;}</style><script>alert(1)</script>', lang: '"><script>' });
  assert.ok(p.includes(':root{--page-bg:#ffffff}'));
  assert.ok(p.includes('lang="en"'));
  assert.equal(p.includes('alert(1)'), false);
  assert.ok(page(SVG, { pageBg: 'rgba(28, 28, 30, 0.9)' }).includes('--page-bg:rgba(28, 28, 30, 0.9)}'));
  assert.ok(page(SVG, { dark: true, pageBg: 'nope' }).includes(':root{--page-bg:#000000}'));
});

test('DP-8 the one in the conversation cannot be zoomed or scroll by itself; the fullscreen enlarged one can', () => {
  assert.ok(page(SVG).includes('maximum-scale=1, user-scalable=no'));
  assert.ok(page(SVG).includes('class=""'));
  const z = page(SVG, { zoom: true });
  assert.ok(z.includes('maximum-scale=8, user-scalable=yes'));
  assert.ok(z.includes('class="cs-zoom"'));
});

test('DP-9 how tall to reserve first: a whole SVG follows its aspect ratio at the conversation width; an HTML fragment gets a medium height first', () => {
  assert.equal(isSvg(SVG), true);
  assert.equal(isSvg(`\n  ${SVG}`), true);
  assert.equal(isSvg(HTML), false);
  assert.equal(isSvg('<svgx>'), false);
  assert.equal(estimateHeight(SVG, 340), 170);
  assert.equal(estimateHeight(SVG, 680), 340);
  assert.equal(estimateHeight('<svg viewBox="0,0,100,50"><rect/></svg>', 300), 150);
  assert.equal(estimateHeight(HTML, 340), GUESS_HEIGHT);
  assert.equal(estimateHeight('<svg><rect/></svg>', 340), GUESS_HEIGHT, 'no viewBox written');
  assert.equal(estimateHeight(SVG, 0), GUESS_HEIGHT, 'width not measured yet');
  // The viewBox of an SVG nested inside does not count
  assert.equal(estimateHeight('<svg width="100%"><svg viewBox="0 0 10 1000"/></svg>', 340), GUESS_HEIGHT);
});

test('DP-10 measured height: rounded, with lower and upper bounds; remembered and used directly on reopening', () => {
  assert.equal(clampHeight(123.2), 124);
  assert.equal(clampHeight(0), 1);
  assert.equal(clampHeight(1e9), MAX_HEIGHT);
  const k = heightKey(SVG, 340, false);
  assert.equal(knownHeight(k), undefined);
  rememberHeight(k, 171);
  assert.equal(knownHeight(k), 171);
  // A changed width, light/dark mode or content is measured again
  assert.notEqual(heightKey(SVG, 680, false), k);
  assert.notEqual(heightKey(SVG, 340, true), k);
  assert.notEqual(heightKey(`${SVG} `, 340, false), k);
});

test('DP-11 buttons that send nothing when tapped are recognized: sendPrompt, forms to fill and hand back', () => {
  assert.equal(hasDeadButtons(HTML), true);
  assert.equal(hasDeadButtons('<g class="node" onclick="sendPrompt (\'x\')"></g>'), true);
  assert.equal(hasDeadButtons('<form class="elicit"><div class="elicit-body"></div></form>'), true);
  assert.equal(hasDeadButtons(SVG), false);
  assert.equal(hasDeadButtons('<button onclick="step()">Next</button>'), false, 'buttons in the image that work on their own do not count');
});

test('DP-12 messages the page sends back: only these kinds, only the expected shape', () => {
  assert.deepEqual(readMessage('{"type":"height","height":312}'), { type: 'height', height: 312 });
  assert.deepEqual(readMessage('{"type":"link","url":"https://couchship.com/x?y=1"}'), { type: 'link', url: 'https://couchship.com/x?y=1' });
  assert.deepEqual(readMessage('{"type":"failed","what":"script"}'), { type: 'failed' });
  assert.deepEqual(readMessage('{"type":"ready"}'), { type: 'ready' });
  assert.deepEqual(readMessage('{"type":"prompt","text":"send this line for me"}'), { type: 'prompt' }, 'the text to send is not carried in');
  for (const bad of ['', 'x', 'null', '[]', '{"type":"height"}', '{"type":"height","height":"9"}', '{"type":"height","height":-1}', '{"type":"height","height":null}', '{"type":"say","text":"x"}', '{"type":"link","url":"javascript:alert(1)"}', '{"type":"link"}', `{"type":"link","url":"https://a.b/${'x'.repeat(5000)}"}`])
    assert.equal(readMessage(bad), null, bad.slice(0, 60));
  assert.equal(readMessage(42), null);
  assert.equal(readMessage(undefined), null);
});

test('DP-13 only http and https web pages can be handed to the browser', () => {
  assert.equal(webLink('https://couchship.com'), 'https://couchship.com');
  assert.equal(webLink(' http://example.com/a '), 'http://example.com/a');
  for (const bad of ['javascript:alert(1)', 'file:///etc/passwd', 'tel:10086', 'couchship://x', 'data:text/html,x', 'about:blank', 'https://', 'https:// evil.com', 'https://a.b/\nx', '', null, 5])
    assert.equal(webLink(bad), null, String(bad));
  assert.equal(linkForAsk('https://a.b/c'), 'https://a.b/c');
  assert.equal(linkForAsk(`https://a.b/${'x'.repeat(300)}`).length, 120);
});

test('DP-14 the web component may only stay on the page it started on and may go nowhere by itself', () => {
  assert.equal(mayLoad('about:blank'), true);
  for (const no of ['https://couchship.com', 'http://localhost:8081', 'file:///x', 'about:config', 'data:text/html,<b>x</b>', 'javascript:1', '']) assert.equal(mayLoad(no), false, no);
});

test('DP-15 which state the computer\'s line is: drawable, too large, no content sent; unrecognized is treated as not sent, no blank block left', () => {
  const at = '2026-12-07T10:00:00Z';
  assert.deepEqual(drawingState({ who: 'note', kind: 'drawing', outcome: 'ok', text: 'dot', code: SVG, at }), { kind: 'ok', code: SVG });
  assert.deepEqual(drawingState({ who: 'note', kind: 'drawing', outcome: 'too_big', text: 'big', at }), { kind: 'too_big' });
  assert.deepEqual(drawingState({ who: 'note', kind: 'drawing', outcome: 'missing', text: '', at }), { kind: 'missing' });
  // Says ok but carries no content or empty content: treated as not sent
  assert.deepEqual(drawingState({ who: 'note', kind: 'drawing', outcome: 'ok', at }), { kind: 'missing' });
  assert.deepEqual(drawingState({ who: 'note', kind: 'drawing', outcome: 'ok', code: '  ', at }), { kind: 'missing' });
  // A newer computer sends a wording this version does not recognize
  assert.deepEqual(drawingState({ who: 'note', kind: 'drawing', outcome: 'as_picture', at }), { kind: 'missing' });
});

test('DP-16 the shell is the generated copy: one of each of the six blanks; the icon font is only fetched from a public origin when used', () => {
  for (const blank of ['{{MODE}}', '{{CLASS}}', '{{LANG}}', '{{VIEWPORT}}', '{{PAGE_BG}}', '{{BODY}}']) assert.equal(DRAWING_SHELL.split(blank).length, 2, blank);
  assert.ok(DRAWING_SHELL.includes("root.querySelector('.ti')"));
  assert.ok(DRAWING_SHELL.includes('https://cdn.jsdelivr.net/npm/@tabler/icons-webfont@'));
  assert.equal(DRAWING_SHELL.includes('<link'), false, 'an image that uses no icons does not fetch that 200+ KB stylesheet');
});
