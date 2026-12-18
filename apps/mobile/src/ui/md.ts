// Claude's words are text with markers (**bold**, `code`, - lists, [name](address)...). On the phone they are shown laid out, without exposing the markers
// (the conversation page is the page with the most operations). Only a few common kinds are recognized; anything unrecognized is plain text. Pure functions, tested in Node; drawn in Markdown.tsx.
export type Span = { text: string; bold?: true; italic?: true; code?: true; href?: string };
export type Block =
  | { kind: 'p'; spans: Span[] }
  | { kind: 'h'; level: number; spans: Span[] }
  | { kind: 'li'; depth: number; mark: string; spans: Span[] }
  | { kind: 'quote'; spans: Span[] }
  | { kind: 'code'; text: string; lang?: string }
  | { kind: 'table'; head: Span[][]; rows: Span[][][] }
  | { kind: 'hr' };

const INLINE = /(`+)([\s\S]+?)\1(?!`)|\*\*(?=\S)([\s\S]*?\S)\*\*|__(?=\S)([\s\S]*?\S)__(?!\w)|(?<![\w*])\*(?=[^\s*])([^*\n]*?[^\s*])\*(?![\w*])|!?\[([^\]\n]+)\]\((<[^>\n]*>|[^()\s]*(?:\([^()\s]*\)[^()\s]*)*)(?:\s+"[^"]*")?\)/;

/** Bold, italic, code, and links within a line. A link keeps only its name; only web addresses (http, https) are tappable, local files and session ids do nothing when tapped and just show the name. */
export function inline(text: string, on: Omit<Span, 'text'> = {}): Span[] {
  const out: Span[] = [];
  const push = (s: Span) => {
    if (s.text) out.push(s);
  };
  let rest = text;
  for (;;) {
    const m = INLINE.exec(rest);
    if (!m) break;
    push({ ...on, text: plain(rest.slice(0, m.index)) });
    if (m[2] !== undefined) push({ ...on, code: true, text: m[2].replace(/^ (.*) $/, '$1') });
    else if (m[3] !== undefined || m[4] !== undefined) out.push(...inline(m[3] ?? m[4], { ...on, bold: true }));
    else if (m[5] !== undefined) out.push(...inline(m[5], { ...on, italic: true }));
    else {
      const url = m[7].replace(/^<|>$/g, '');
      out.push(...inline(m[6], /^https?:\/\//i.test(url) ? { ...on, href: url } : on));
    }
    rest = rest.slice(m.index + m[0].length);
  }
  push({ ...on, text: plain(rest) });
  return out;
}
const plain = (s: string) => s.replace(/\\([\\`*_{}[\]()#+\-.!|>~])/g, '$1');

const cells = (l: string) => {
  const parts: string[] = [];
  let cur = '';
  let code = false;
  for (let i = 0; i < l.length; i++) {
    const c = l[i];
    if (c === '\\' && l[i + 1] === '|') (cur += '|'), i++;
    else if (c === '|' && !code) parts.push(cur), (cur = '');
    else {
      if (c === '`') code = !code;
      cur += c;
    }
  }
  parts.push(cur);
  if (!parts[0].trim()) parts.shift();
  if (parts.length && !parts[parts.length - 1].trim()) parts.pop();
  return parts.map((x) => inline(x.trim()));
};
const RULE = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;
const LIST = /^(\s*)([-*+•]|\d{1,3}[.)、])\s+(.*)$/;

export function parse(src: string): Block[] {
  const lines = src.replace(/\r\n?/g, '\n').replace(/\t/g, '    ').split('\n');
  const out: Block[] = [];
  let para: string[] = [];
  const flush = () => {
    if (para.length) out.push({ kind: 'p', spans: inline(para.join('\n')) });
    para = [];
  };
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i].trimEnd();
    const fence = /^\s*(`{3,}|~{3,})\s*([^\s`]*)/.exec(l);
    if (fence) {
      flush();
      const body: string[] = [];
      for (i++; i < lines.length && !lines[i].trim().startsWith(fence[1]); i++) body.push(lines[i].trimEnd());
      // keep the language marker (the "bash" of ```bash): needed to decide whether it carries "Run" (runnable.ts)
      if (body.some((x) => x.trim())) out.push({ kind: 'code', text: body.join('\n').replace(/^\n+|\n+$/g, ''), ...(fence[2] ? { lang: fence[2] } : {}) });
      continue;
    }
    if (!l.trim()) {
      flush();
      continue;
    }
    const h = /^\s{0,3}(#{1,6})\s+(.*?)\s*#*$/.exec(l);
    if (h) {
      flush();
      out.push({ kind: 'h', level: h[1].length, spans: inline(h[2]) });
      continue;
    }
    if (/^\s{0,3}([-*_])(\s*\1){2,}\s*$/.test(l)) {
      flush();
      out.push({ kind: 'hr' });
      continue;
    }
    if (l.includes('|') && RULE.test(lines[i + 1] ?? '') && (lines[i + 1] ?? '').includes('-')) {
      const head = cells(l);
      if (head.length > 1 || l.trim().startsWith('|')) {
        flush();
        const rows: Span[][][] = [];
        for (i += 2; i < lines.length && lines[i].includes('|') && lines[i].trim(); i++) rows.push(cells(lines[i]));
        i--;
        out.push({ kind: 'table', head, rows });
        continue;
      }
    }
    const li = LIST.exec(l);
    if (li) {
      flush();
      // the next indented line continues this item
      let body = li[3];
      while (i + 1 < lines.length && /^\s{2,}\S/.test(lines[i + 1]) && !LIST.test(lines[i + 1]) && !/^\s*(`{3,}|~{3,})/.test(lines[i + 1])) body += `\n${lines[++i].trim()}`;
      const task = /^\[([ xX])\]\s+/.exec(body);
      out.push({ kind: 'li', depth: Math.min(3, Math.floor(li[1].length / 2)), mark: /^\d/.test(li[2]) ? li[2].replace(/[)、]$/, '.') : '•', spans: inline(task ? body.slice(task[0].length) : body) });
      continue;
    }
    const q = /^\s{0,3}>\s?(.*)$/.exec(l);
    if (q) {
      flush();
      const body = [q[1]];
      while (i + 1 < lines.length && /^\s{0,3}>/.test(lines[i + 1])) body.push(lines[++i].replace(/^\s{0,3}>\s?/, '').trimEnd());
      out.push({ kind: 'quote', spans: inline(body.join('\n').trim()) });
      continue;
    }
    para.push(l.trim());
  }
  flush();
  return out;
}
