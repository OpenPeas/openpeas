// When no computer is named, which one gets this draft: only one (giving it to several would write one copy each). Prefer one that is awake, then the one most recently worked on, then the one most recently online.
export type PcPick = { pc: string; awake: boolean; /** When work was last done on it */ used: number; lastSeen: number };
export function choosePc(all: PcPick[]): string | undefined {
  return [...all].sort((a, b) => Number(b.awake) - Number(a.awake) || b.used - a.used || b.lastSeen - a.lastSeen)[0]?.pc;
}
