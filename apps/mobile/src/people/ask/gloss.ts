// When my clone or my window writes to the other person in their language and I can't read it, show an extra "Meaning: ..." line.
// The meaning is written by the computer (self.ask.gloss, the whole list) and looked up by exact original text; if both people share a language there is no list and nothing extra is shown. Pure functions.
type Tr = (key: string, opts?: Record<string, unknown>) => string;

/** The list the computer sends: [{text, mine}]; unrecognised entries are skipped */
export function readGloss(v: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  for (const x of Array.isArray(v) ? v : []) if (x && typeof x.text === 'string' && typeof x.mine === 'string' && x.text.trim() && x.mine.trim()) out[x.text.trim()] = x.mine.trim();
  return out;
}

/** How many sentences are kept per matter; same as the computer (ask_lang.rs KEPT) */
const KEPT = 80;
/** Merge new into old: after a different computer takes over the matter its list starts empty, and earlier meanings must not vanish. The same sentence takes the new value; when there are too many, the oldest are dropped */
export function mergeGloss(was: Record<string, string> | undefined, now: Record<string, string>): Record<string, string> {
  const all = Object.entries(was ?? {}).filter(([k]) => !(k in now));
  return Object.fromEntries([...all, ...Object.entries(now)].slice(-KEPT));
}

/** What this sentence means in my language; none if it is already my language or the computer never said */
export function meaningOf(gloss: Record<string, string> | undefined, text: string | null | undefined): string | undefined {
  const x = text?.trim();
  if (!gloss || !x) return undefined;
  if (gloss[x]) return gloss[x];
  // Several questions combined into one block: one sentence per line
  const each = x.split('\n').map((l) => gloss[l.trim()]);
  return each.length > 1 && each.every(Boolean) ? each.join('\n') : undefined;
}

/** Between the original and the meaning: a line break plus an invisible character. The UI splits on it; original as usual, meaning in smaller grey text (screens/ask/Meant.tsx) */
const SPLIT = '\n\u2063';
export const addMeaning = (text: string, meaning: string | undefined, tr: Tr): string => (meaning ? `${text}${SPLIT}${tr('ask.meaning', { x: meaning })}` : text);
/** Add a meaning line under the original; without a meaning, return the original as is */
export const withMeaning = (gloss: Record<string, string> | undefined, text: string, tr: Tr): string => addMeaning(text, meaningOf(gloss, text), tr);
/** Split into the original and the "Meaning: ..." line; the second item is undefined when there is no meaning */
export function splitMeaning(x: string): [string, string | undefined] {
  const i = x.lastIndexOf(SPLIT);
  return i < 0 ? [x, undefined] : [x.slice(0, i), x.slice(i + SPLIT.length)];
}
