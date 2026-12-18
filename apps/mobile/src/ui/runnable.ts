// Which code in a Claude reply carries a "Run" button, and what a tap runs (per the official behavior, only single-line ones).
// Only looks at code that has already been laid out: a code block marked as a command (bash, sh, shell, zsh, console and the like) with only one line after trimming blank lines at both ends; or code blocks and
// inline code written as "! command" (what Claude tells you to type with an exclamation mark on your computer), which runs the command after the exclamation mark. No other commands are guessed from the prose.
// "!npm test" with no space after the exclamation mark is also recognized (Claude Code itself recognizes it), but it must carry at least one argument: "!ls", "!important", "!foo"
// cannot be told apart from a "not" in code, so they are not recognized. In one reply the same command carries only one button, at the place where it first appears (paragraphs, headings, lists, quotes, tables,
// code blocks all count).
import type { Block, Span } from './md.ts';

// Mac uses the same rules (apps/desktop/mac/CouchShip/Runnable.swift), and the examples for both sides are in docs/protocol/samples/runnable/cases.json.

/** Languages of a code block marked as a command */
const SHELL = new Set(['bash', 'sh', 'shell', 'zsh', 'console', 'shellsession']);

/** A one-line command, or null: empty or multi-line ones do not count */
function single(text: string): string | null {
  const t = text.replace(/^\s*\n|\n\s*$/g, '').trim();
  return t !== '' && !t.includes('\n') ? t : null;
}

/** The command after the exclamation mark in "! command"; null if not written that way (including !important and != and the like) */
function bang(text: string): string | null {
  const t = text.trim();
  const spaced = /^!\s+(\S[\s\S]*)$/.exec(t);
  if (spaced) return single(spaced[1]);
  // Without a space: the first word looks like a command name (lowercase letters, digits, -, _, ., /) and has arguments after it; ones with &&, ||, ?, :, ==, or parentheses are a "not" in code,
  // such as `!isValid && x`, `!done ? a : b`, which are not recognized
  const tight = /^!([a-z0-9._/-]+[ \t]+\S.*)$/.exec(t);
  return tight && !CODE_MARKS.test(t) ? single(tight[1]) : null;
}

/** Code symbols that, when they appear without a space, mean it is not treated as a command */
const CODE_MARKS = /&&|\|\||\?|:|==|[()]/;

/** What a code block runs when it carries "Run"; null if it does not */
export function runnableBlock(lang: string | undefined, text: string): string | null {
  const one = single(text);
  if (one === null) return null;
  const b = bang(one);
  if (b !== null) return b;
  if (!SHELL.has((lang ?? '').trim().toLowerCase())) return null;
  // A command-line style block often has a prompt "$ " in front
  const c = one.replace(/^\$\s+/, '');
  return c === '$' || c === '' ? null : c;
}

/** What inline code runs when it carries "Run": only "! command" is recognized */
export function runnableInline(text: string): string | null {
  return bang(text);
}

/** The commands in one reply that carry "Run", in order of appearance, once each (inline code in paragraphs, headings, lists, quotes, tables, and code blocks) */
export function runnableIn(blocks: Block[]): string[] {
  return [...runPlan(blocks).values()];
}

/**
 * Which position in one reply carries which "Run", worked out before drawing (if recorded while drawing, the button is lost when the same passage is drawn several times). The same command is carried only where it first appears.
 * Position: code block `block`; the j-th piece of text in a paragraph, heading, list, quote `block:j`; table header k-th cell `block:hk:j`; row r k-th cell `block:rr:ck:j`.
 */
export function runPlan(blocks: Block[]): Map<string, string> {
  const seen = new Set<string>();
  const at = new Map<string, string>();
  const put = (key: string, c: string | null) => {
    if (c === null || seen.has(c)) return;
    seen.add(c);
    at.set(key, c);
  };
  const spans = (pre: string, list: Span[]) =>
    list.forEach((s, j) => {
      if (s.code) put(`${pre}:${j}`, runnableInline(s.text));
    });
  blocks.forEach((b, i) => {
    if (b.kind === 'code') put(`${i}`, runnableBlock(b.lang, b.text));
    else if (b.kind === 'table') {
      b.head.forEach((c, k) => spans(`${i}:h${k}`, c));
      b.rows.forEach((r, ri) => r.forEach((c, k) => spans(`${i}:r${ri}:c${k}`, c)));
    } else if (b.kind !== 'hr') spans(`${i}`, b.spans);
  });
  return at;
}
