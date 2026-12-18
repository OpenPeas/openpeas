// Command-line coloring: program name, arguments, text in quotes, pipe, &&, ";", path, one color each.
// Only to make it readable, not full shell syntax: anything not recognized is treated as plain text as is. Pure functions, tested in Node; the same set on Mac (ProcessTimeline.swift).

export type TokKind = 'prog' | 'flag' | 'str' | 'pipe' | 'and' | 'semi' | 'redir' | 'path' | 'var' | 'text' | 'space';
export type Tok = { k: TokKind; s: string };

/** Whether a word is a path: contains /, starts with ~ or ./ */
const isPath = (w: string) => /^(~|\.{1,2})?\//.test(w) || (w.includes('/') && !/^[a-z]+:\/\//i.test(w) && !w.startsWith('-'));

export function shellTokens(cmd: string): Tok[] {
  const out: Tok[] = [];
  let i = 0;
  let wantProg = true;
  // On entering $( or (, remember whether the outer level is waiting for a program name, and restore it on leaving (x=$(date) npm test: after leaving, the next word is still a program name)
  const outer: boolean[] = [];
  const push = (k: TokKind, s: string) => {
    const last = out[out.length - 1];
    if (last && last.k === k && (k === 'space' || k === 'text')) last.s += s;
    else out.push({ k, s });
  };
  while (i < cmd.length) {
    const c = cmd[i];
    if (c === ' ' || c === '\t' || c === '\n' || c === '\r') {
      let j = i;
      while (j < cmd.length && /\s/.test(cmd[j])) j++;
      const ws = cmd.slice(i, j);
      push('space', ws);
      if (ws.includes('\n')) wantProg = true;
      i = j;
      continue;
    }
    // Operators: || && | ; and redirects
    const two = cmd.slice(i, i + 2);
    if (two === '&&' || two === '||') {
      push(two === '&&' ? 'and' : 'pipe', two);
      i += 2;
      wantProg = true;
      continue;
    }
    if (c === '|') {
      push('pipe', c);
      i += 1;
      wantProg = true;
      continue;
    }
    if (c === ';') {
      push('semi', c);
      i += 1;
      wantProg = true;
      continue;
    }
    const redir = /^(\d>&\d|&>|\d?>>?|\d?<)/.exec(cmd.slice(i));
    if (redir) {
      push('redir', redir[0]);
      i += redir[0].length;
      continue;
    }
    if (c === '(' || c === ')' || c === '{' || c === '}') {
      push('text', c);
      i += 1;
      if (c === '(' || c === '{') {
        outer.push(wantProg);
        wantProg = true;
      } else wantProg = outer.pop() ?? false;
      continue;
    }
    // Text in quotes (single or double quotes) together with the quotes
    if (c === '"' || c === "'") {
      let j = i + 1;
      while (j < cmd.length && cmd[j] !== c) j += cmd[j] === '\\' && c === '"' ? 2 : 1;
      push('str', cmd.slice(i, Math.min(j + 1, cmd.length)));
      i = j + 1;
      wantProg = false;
      continue;
    }
    // $(...) holds a new command; $VAR, ${VAR} are variables
    if (c === '$' && cmd[i + 1] === '(') {
      push('var', '$(');
      i += 2;
      outer.push(wantProg);
      wantProg = true;
      continue;
    }
    if (c === '$') {
      const m = /^\$(\{[^}]*\}|[A-Za-z_][A-Za-z0-9_]*|[0-9@*#?$!-])/.exec(cmd.slice(i));
      const s = m ? m[0] : '$';
      push('var', s);
      i += s.length;
      wantProg = false;
      continue;
    }
    // A word: up to whitespace, an operator, or a quote
    let j = i;
    while (j < cmd.length && !/[\s|;&<>()"'{}$]/.test(cmd[j])) j++;
    if (j === i) {
      push('text', c);
      i += 1;
      continue;
    }
    const w = cmd.slice(i, j);
    if (wantProg && /^[A-Za-z_][A-Za-z0-9_]*=/.test(w)) push('var', w); // FOO=bar cmd: a setting in front, the program name is still after it
    else if (wantProg) {
      push('prog', w);
      wantProg = false;
    } else if (w.startsWith('-') && w.length > 1) push('flag', w);
    else if (isPath(w)) push('path', w);
    else push('text', w);
    i = j;
  }
  return out;
}

/** The color of each kind: a bright color on a dark background (dark in both dark and light mode) */
export const TERM = {
  bg: '#1D1E22',
  bgDark: '#17181C',
  border: 'rgba(255,255,255,0.10)',
  head: '#9A9DA6',
  prompt: '#7E828C',
  colors: {
    prog: '#6FC3FF',
    flag: '#FFB86B',
    str: '#A5E07F',
    pipe: '#FF79B4',
    and: '#C8A2FF',
    semi: '#FF8A7A',
    redir: '#FF79B4',
    path: '#6FE0CF',
    var: '#F3D27A',
    text: '#E8E9EC',
    space: '#E8E9EC',
  } satisfies Record<TokKind, string>,
};
