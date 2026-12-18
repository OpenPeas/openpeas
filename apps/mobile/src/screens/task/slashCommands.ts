// The command list that pops up when typing "/" in the input box (appears when "/" is typed; for common ones we write a description, all the ones Claude lists are shown, tapping fills one into the input box).
// Command names follow the user's own Claude Code (computer.commands, read by the helper on the computer, only Claude's built-in ones).
// Common ones have a one-line description we wrote (language file slash.cmd.*, the same set as the Mac's apps/desktop/mac/strings/slash_commands.py), placed first in that set's order;
// the rest follow Claude's order with only the command name. At most SLASH_ROWS rows are shown, no scrolling in the small box, and a line below says how many more there are.
export type SlashCommand = { name: string; aliases?: string[] };
export type SlashRow = { name: string; described: boolean };

/** At most how many rows the list shows (phone) */
export const SLASH_ROWS = 6;

/** The command name being typed in the input box: starts with "/" and no space typed yet; otherwise the list does not appear */
export function slashTyping(draft: string): string | null {
  const m = draft.match(/^\/(\S*)$/);
  return m ? m[1].toLowerCase() : null;
}

/**
 * Filter and sort by what is typed: first those whose name or alias starts with it, then those containing it in the name; within the same tier, ones with a description come first (in the description set's order), the rest follow Claude's order.
 * described: command names that have our own description, in the order they are to be listed (the keys of language file slash.cmd).
 */
export function slashMatches(draft: string, commands: SlashCommand[] | undefined, described: string[], max = SLASH_ROWS): { rows: SlashRow[]; more: number } | null {
  const DESCRIBED = described;
  const q = slashTyping(draft);
  if (q === null || !commands?.length) return null;
  const rank = (c: SlashCommand): number => {
    const names = [c.name, ...(c.aliases ?? [])].map((n) => n.toLowerCase());
    if (names.some((n) => n.startsWith(q))) return 0;
    if (q && c.name.toLowerCase().includes(q)) return 1;
    return -1;
  };
  const order = (c: SlashCommand, i: number): number => {
    const d = DESCRIBED.indexOf(c.name);
    return d >= 0 ? d : DESCRIBED.length + i;
  };
  const hits = commands
    .map((c, i) => ({ c, r: rank(c), o: order(c, i) }))
    .filter((x) => x.r >= 0)
    .sort((a, b) => a.r - b.r || a.o - b.o);
  if (!hits.length) return null;
  return {
    rows: hits.slice(0, max).map(({ c }) => ({ name: c.name, described: DESCRIBED.includes(c.name) })),
    more: Math.max(0, hits.length - max),
  };
}

/** One in the list was tapped: fill it into the input box with a trailing space so typing can continue (not sent directly) */
export function slashFill(name: string): string {
  return `/${name} `;
}
