// How much of a file the changes page shows at first (TDDF). Pure functions, tested in Node.
import type { DiffLine, TaskDiff } from '../../sync/ledger.ts';

/** When a new file is too long, show only the first few lines. */
export const NEW_FILE_HEAD = 8;

export function firstChunk(f: TaskDiff['files'][number], expanded: boolean): { lines: DiffLine[]; moreHunks: number; moreLines: number } {
  const hunks = f.hunks ?? [];
  if (f.hidden || hunks.length === 0) return { lines: [], moreHunks: 0, moreLines: 0 };
  if (expanded) return { lines: hunks.flatMap((h, i) => (i === 0 ? h.lines : [{ op: ' ' as const, text: '⋯' }, ...h.lines])), moreHunks: 0, moreLines: 0 };
  const first = hunks[0].lines;
  if (f.new && hunks.length === 1 && first.length > NEW_FILE_HEAD) {
    return { lines: first.slice(0, NEW_FILE_HEAD), moreHunks: 0, moreLines: first.length - NEW_FILE_HEAD };
  }
  return { lines: first, moreHunks: hunks.length - 1, moreLines: 0 };
}

/** Which line to write when the computer cannot provide the changes (task.diff error; unrecognized ones are treated as failed). null if no error. */
export function diffErrorKey(d: { error?: string } | null | undefined): 'diff.noFolder' | 'diff.notGit' | 'diff.failed' | null {
  if (!d?.error) return null;
  return d.error === 'no_folder' ? 'diff.noFolder' : d.error === 'not_git' ? 'diff.notGit' : 'diff.failed';
}
