// Pure functions for the error log, tested in Node (log.ts does the reading and writing).
export type ErrorItem = { at: number; kind: string; text: string };
export const MAX_ERRORS = 5;
const MAX_TEXT = 6000;

/** Strip the long path from the computer that built the bundle, keeping only the file name and line number. */
const short = (s: string) => s.replace(/\/[^\s()]*\/([^\s()/]+\.(?:jsbundle|bundle|js))/g, '$1');

/** Write one error as text: the cause and which steps it happened in. */
export function errorText(e: unknown): string {
  const x = e as { name?: unknown; message?: unknown; stack?: unknown; componentStack?: unknown } | null;
  const head = x && typeof x === 'object' && x.message !== undefined ? `${String(x.name ?? 'Error')}: ${String(x.message)}` : String(e);
  const more = [x?.stack, x?.componentStack].filter((s): s is string => typeof s === 'string' && s !== '').map((s) => s.replace(head, '').trim());
  return short([head, ...more].filter(Boolean).join('\n')).slice(0, MAX_TEXT);
}

/** Merge the ones stored in several places into one: newest first, at most 5, malformed ones dropped. */
export function mergeErrors(...lists: unknown[]): ErrorItem[] {
  return lists
    .flatMap((l) => (Array.isArray(l) ? l : []))
    .filter((x): x is ErrorItem => !!x && typeof x.at === 'number' && Number.isFinite(x.at) && typeof x.text === 'string')
    .map((x) => ({ at: x.at, kind: String(x.kind ?? ''), text: short(x.text).slice(0, MAX_TEXT) }))
    .sort((a, b) => b.at - a.at)
    .slice(0, MAX_ERRORS);
}

/** The text sent by "Send to us". */
export function errorReport(items: ErrorItem[], version: string): string {
  return [`OpenPeas ${version}`, ...items.map((x) => `${new Date(x.at).toISOString()} ${x.kind}\n${x.text}`)].join('\n\n');
}
