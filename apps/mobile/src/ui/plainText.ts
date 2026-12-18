// What is copied out is the text on the screen, without layout symbols: Claude's words are text with markers (**bold**, `code`, [name](address)...),
// shown laid out on the screen (md.ts, Markdown.tsx), and the "Copy" and "Share" under each turn also get the laid-out version (timeline.ts turnReplies).
// Pure functions, tested in Node.
import { parse, type Block, type Span } from './md.ts';

const words = (spans: Span[]): string => spans.map((s) => s.text).join('');

/** What text a block is on the screen. A list carries the bullet or number in front and is indented by level; a table follows the phone drawing: one group per row, the first cell on one line, the rest as "column name  content". */
export function blockText(b: Block): string {
  switch (b.kind) {
    case 'p':
    case 'h':
    case 'quote':
      return words(b.spans);
    case 'li':
      return `${'  '.repeat(b.depth)}${b.mark} ${words(b.spans)}`;
    case 'code':
      return b.text;
    case 'table':
      return b.rows
        .map((r) =>
          r
            .map((c, k) => (c.length ? (k && b.head[k]?.length ? `${words(b.head[k])}  ${words(c)}` : words(c)) : ''))
            .filter(Boolean)
            .join('\n'),
        )
        .filter(Boolean)
        .join('\n\n');
    default:
      return '';
  }
}

/** What text a whole marked-up passage is on screen: one blank line between blocks, list items sit together. */
export function plainOf(text: string): string {
  const blocks = parse(text);
  let out = '';
  blocks.forEach((b, i) => {
    const s = blockText(b);
    if (!s) return;
    const prev = blocks[i - 1];
    out += out ? (b.kind === 'li' && prev?.kind === 'li' ? '\n' : '\n\n') : '';
    out += s;
  });
  return out;
}

/** The text copied from a question card: the question, below it one option per line (with its description following). With several questions asked together, one paragraph per question. */
export function askText(q: { title: string; options?: { label: string; description?: string }[]; parts?: { question: string; options: { label: string; description?: string }[] }[] }): string {
  const opts = (list: { label: string; description?: string }[] | undefined) => (list ?? []).map((o) => (o.description?.trim() ? `${o.label}：${o.description.trim()}` : o.label));
  if (q.parts && q.parts.length > 1) return q.parts.map((p) => [p.question, ...opts(p.options)].join('\n')).join('\n\n');
  return [q.title, ...opts(q.options ?? q.parts?.[0]?.options)].filter((x) => x.trim() !== '').join('\n');
}
