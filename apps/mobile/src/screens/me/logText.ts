// What one action-log row says (time, what was done, the target). Pure functions, tested in Node.
import type { LogItem } from '../../sync/ledger.ts';
import { choiceText } from '../today/recap.ts';

type Tr = (key: string, opts?: Record<string, unknown>) => string;

const KINDS = new Set(['answer', 'say', 'stop', 'new', 'merge', 'release', 'tier', 'verify', 'fork', 'file', 'model', 'auto_read', 'rule_add', 'rule_remove', 'remove_device', 'rename', 'clone']);

// The computer records codes (allow, auto, ...); write them as UI words (six-language walkthrough: it used to print "Answered: allow" and "Switched permission level: auto" as is)
const TIER_KEY: Record<string, string> = { ask: 'newtask.permAsk', auto: 'newtask.permAuto', official: 'newtask.permOfficial' };

export function logLine(it: LogItem, tr: Tr): string {
  const k = KINDS.has(it.kind) ? it.kind : 'other';
  // Write "didn't understand" as one sentence
  if (k === 'answer' && it.text === 'explain') return tr('pane.explain.log');
  const tier = k === 'tier' ? TIER_KEY[(it.text ?? '').trim()] : undefined;
  // A rule is recorded as "allow git diff": the first word is a code
  const rule = k === 'rule_add' ? /^(allow|deny) (.+)$/s.exec(it.text ?? '') : null;
  const text = k === 'answer' ? choiceText(it.text, tr) : tier ? tr(tier) : rule ? `${choiceText(rule[1], tr)} ${rule[2]}` : it.text;
  return tr(`log.kind.${k}`, { text: text ?? '' });
}

/** Summary on the "Me" home: N today · M messages sent for you, all delivered / K not delivered. */
export function logSummary(items: LogItem[] | null, now: number, tr: Tr): string {
  if (!items) return tr('me.logEmpty');
  const today = new Date(now).toDateString();
  const todays = items.filter((x) => new Date(x.at).toDateString() === today);
  if (todays.length === 0) return tr('me.logNoneToday');
  const says = todays.filter((x) => x.kind === 'say');
  if (says.length === 0) return tr('me.logToday', { n: todays.length });
  const failed = says.filter((x) => x.delivered === false).length;
  return tr(failed ? 'me.logTodaySaysFailed' : 'me.logTodaySays', { n: todays.length, m: says.length, k: failed });
}
