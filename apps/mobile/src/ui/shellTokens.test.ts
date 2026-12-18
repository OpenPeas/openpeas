// 6.1 Command-line coloring: program name, arguments, text in quotes, pipe, &&, ";", path, one kind each.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { shellTokens, TERM } from './shellTokens.ts';

const kinds = (cmd: string) => shellTokens(cmd).filter((x) => x.k !== 'space').map((x) => `${x.k}:${x.s}`);

test('6.1 the one in the screenshot: program name, arguments, text in quotes, path', () => {
  assert.deepEqual(kinds('grep -n "pub fn card_later" -A25 crates/ledger/src/lib.rs'), ['prog:grep', 'flag:-n', 'str:"pub fn card_later"', 'flag:-A25', 'path:crates/ledger/src/lib.rs']);
});

test('6.1 after a pipe, && or ";" comes the program name of the next command; also inside $( )', () => {
  assert.deepEqual(kinds("cd ~/p && ls -la | head -5; echo 'ok'"), ['prog:cd', 'path:~/p', 'and:&&', 'prog:ls', 'flag:-la', 'pipe:|', 'prog:head', 'flag:-5', 'semi:;', 'prog:echo', "str:'ok'"]);
  assert.deepEqual(kinds('echo "$(wc -c < a.txt)"').slice(0, 2), ['prog:echo', 'str:"$(wc -c < a.txt)"']);
  assert.deepEqual(kinds('x=$(date) FOO=1 npm test 2>&1 || true'), ['var:x=', 'var:$(', 'prog:date', 'text:)', 'var:FOO=1', 'prog:npm', 'text:test', 'redir:2>&1', 'pipe:||', 'prog:true']);
});

test('6.1 joined back it is the original, not a character lost; every kind has a color', () => {
  for (const c of ['ps aux | grep -i "daily" | head; ls ~/.claude/jobs | while read j; do python3 -c "print(1)"; done', 'sqlite3 -readonly "file:a.sqlite?mode=ro" ".tables"', '']) {
    assert.equal(shellTokens(c).map((x) => x.s).join(''), c);
  }
  for (const k of Object.keys(TERM.colors)) assert.match((TERM.colors as Record<string, string>)[k], /^#[0-9A-F]{6}$/i);
});
