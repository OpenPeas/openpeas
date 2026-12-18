// Text on the "Permission" capsule: Ask every time / Auto (normal) · H:MM left / Auto (official). Pure functions, tested in Node.
import type { Task } from '../../sync/ledger.ts';

type Tr = (key: string, opts?: Record<string, unknown>) => string;

/** How long the away timer has left, as H:MM; null if unset or already due (when due the computer switches back to ask every time). */
export function awayLeft(awayUntil: string | null | undefined, now: number): string | null {
  const t = awayUntil ? Date.parse(awayUntil) : NaN;
  if (!Number.isFinite(t) || t <= now) return null;
  const m = Math.ceil((t - now) / 60_000);
  return `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}`;
}

export function tierPillText(t: Task, now: number, tr: Tr): string {
  if (t.tier === 'auto') {
    const left = awayLeft(t.away_until, now);
    return left ? tr('detail.tierAutoLeft', { left }) : tr('task.tier.auto');
  }
  return tr(`task.tier.${t.tier}`);
}
