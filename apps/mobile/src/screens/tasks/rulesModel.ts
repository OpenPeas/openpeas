// Pure logic of the project's auto-approve rules page.
// The protocol currently has only auto.rule.add; it lacks "this project's rule list", "things that always ask you" and "recently used commands".
// So "recently used commands" first use what the phone already has: this project's commands in the auto-approve log, plus the commands of this project's permission cards still pending in the ledger.
import type { AutoItem, Card, Task } from '../../sync/ledger.ts';
import type { SendStatus } from '../../sync/core.ts';

const LIMIT = 10; // suggest 10 entries

/** With two or more PCs connected, the caller first filters items, cards and tasks to this PC (RulesScreen); the project name itself carries no PC name (multi.ts). */
export function recentCommands(p: { items: AutoItem[]; cards: Card[]; tasks: Task[]; project: string; limit?: number }): string[] {
  const projectOf = new Map(p.tasks.map((t) => [t.id, t.project]));
  const seen: { cmd: string; at: number }[] = [];
  for (const it of p.items) if (it.project === p.project) seen.push({ cmd: it.command, at: Date.parse(it.at) });
  for (const c of p.cards) {
    if (c.kind !== 'permission' || typeof c.command !== 'string') continue;
    if (projectOf.get(c.task_id) !== p.project) continue;
    seen.push({ cmd: c.command, at: Date.parse(c.since) });
  }
  seen.sort((a, b) => b.at - a.at);
  const out: string[] = [];
  for (const x of seen) {
    const cmd = (x.cmd ?? '').trim();
    if (cmd && !out.includes(cmd)) out.push(cmd);
    if (out.length >= (p.limit ?? LIMIT)) break;
  }
  return out;
}

export type AddResult = { kind: 'idle' } | { kind: 'sending' } | { kind: 'applied' } | { kind: 'baseline'; rule: string | null } | { kind: 'tooBroad' } | { kind: 'failed' } | { kind: 'unsent' };

/** The rules the PC returns in auto.state: this project's, in the order the PC gave. */
export function rulesOf<R extends { project_id: string }>(rules: R[] | undefined, projectId: string): R[] {
  return (rules ?? []).filter((r) => r.project_id === projectId);
}

/** How far the add-rule command has got (the PC replies with auto.result). */
export function addResult(st: SendStatus | undefined): AddResult {
  if (!st) return { kind: 'idle' };
  if (st.kind === 'sending' || st.kind === 'acked') return { kind: 'sending' };
  if (st.kind === 'expired') return { kind: 'unsent' };
  const o = st.result.outcome;
  if (o === 'applied') return { kind: 'applied' };
  if (o === 'hits_baseline') return { kind: 'baseline', rule: st.result.rule ?? null };
  if (o === 'too_broad') return { kind: 'tooBroad' };
  return { kind: 'failed' };
}
