// The "Helper" and "Use Chrome" options on the new-task page. Pure functions, tested in Node.
// Helper: the Claude Code built-in helpers read by the computer (computer.agents), default "unspecified"; for the built-in ones we write a one-line note,
// others (added later by Claude) show only the name. Names stay as Claude has them, untranslated, and --agent <name> is passed when opening the task.
// Chrome: off by default (does not follow the last choice), --chrome is passed when opening the task.
// Helper card: normally shows which one is in use and the names that can be chosen; tapping "More" expands all in place (agentChoices).
import type { MenuEntry } from '../../ui/native/menuButtonView.ts';

type Tr = (key: string, opts?: Record<string, unknown>) => string;

/** The built-in helpers we wrote notes for (the 7 listed by Claude Code 2.1.339 in a measurement). */
export const KNOWN_AGENTS = ['claude', 'claude-code-guide', 'Explore', 'general-purpose', 'Plan', 'statusline-setup', 'web-fetch'] as const;

const NONE = 'agent:none';

/** Helper names this computer can choose; null on old computers that do not send agents (the page then has no such picker). */
export function offeredAgents(pc?: { agents?: { name: string }[] | null } | null): string[] | null {
  const a = pc?.agents;
  if (!Array.isArray(a)) return null;
  const names = a.map((x) => x?.name).filter((n): n is string => typeof n === 'string' && n.length > 0);
  return names.length ? names : null;
}

/** The choice only counts if it is still in this computer's list (after moving to a project on another computer that lacks it, fall back to unspecified). */
export const pickedAgent = (picked: string | null, offered: string[] | null): string | null =>
  picked && offered?.includes(picked) ? picked : null;

/** What the pick button says: unspecified says "No helper specified", a choice says its name. */
export const agentLabel = (agent: string | null, tr: Tr): string => agent ?? tr('agent.noneShort');

/** The one-line note for a helper: built-in ones get our wording, others none. */
export const agentDesc = (name: string, tr: Tr): string | undefined =>
  (KNOWN_AGENTS as readonly string[]).includes(name) ? tr(`agent.desc.${name}`) : undefined;

/** Menu: "Unspecified" first, then the computer's order; the one in use has a check. */
export function agentMenu(o: { agent: string | null; offered: string[] }, tr: Tr): MenuEntry[] {
  return [
    { id: NONE, title: tr('agent.none'), sub: tr('agent.noneDesc'), on: o.agent === null },
    ...o.offered.map((n) => {
      const sub = agentDesc(n, tr);
      return { id: `agent:${n}`, title: n, ...(sub ? { sub } : {}), on: o.agent === n };
    }),
  ];
}

/** Which menu row was tapped: null is unspecified, undefined means it is not from this menu. */
export function agentPicked(id: string): string | null | undefined {
  if (id === NONE) return null;
  return id.startsWith('agent:') ? id.slice('agent:'.length) : undefined;
}

/** Whether "Use Chrome" is on: what was tapped on this page counts, untapped means off; an old computer without new_task_chrome gives null (no card). */
export function chromeOn(picked: boolean | null, pc?: { new_task_chrome?: boolean | null } | null): boolean | null {
  if (typeof pc?.new_task_chrome !== 'boolean') return null;
  return picked ?? false;
}

/** The expanded helpers: "Unspecified" first, then the computer's order; name null means unspecified. */
export function agentChoices(offered: string[], tr: Tr): { name: string | null; title: string; desc?: string }[] {
  return [
    { name: null, title: tr('agent.none'), desc: tr('agent.noneDesc') },
    ...offered.map((n) => {
      const desc = agentDesc(n, tr);
      return { name: n, title: n, ...(desc ? { desc } : {}) };
    }),
  ];
}

/** When collapsed, the "Can choose: ..." row: names other than the one in use (unspecified counts as one). */
export function otherAgents(agent: string | null, offered: string[], tr: Tr): string[] {
  return agentChoices(offered, tr).filter((c) => c.name !== agent).map((c) => c.title);
}

/** What is sent: only if the computer knows them; unspecified helper and Chrome off send nothing. */
export function agentChromeOpts(agent: string | null, chrome: boolean | null): { agent?: string; chrome?: boolean } {
  return { ...(agent ? { agent } : {}), ...(chrome !== null ? { chrome } : {}) };
}
