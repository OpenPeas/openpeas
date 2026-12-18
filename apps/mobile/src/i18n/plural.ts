// Plurals: the numbers in copy are all named {{n}}. Entries with a singular form get an extra "key_one"; the rest keep using the original key:
// English uses _one for 1; French uses _one for both 0 and 1; Chinese/Japanese/Korean have no plural distinction and no _one.
// If a sentence has two numbers, the second one must be worded without a singular/plural distinction (e.g. "Allowed: {{a}}").
export function withCount<T>(opts: T): T {
  if (opts && typeof opts === 'object' && !('count' in opts)) {
    const n = (opts as any).n;
    const num = typeof n === 'number' ? n : typeof n === 'string' && /^\d+$/.test(n) ? Number(n) : undefined;
    if (num !== undefined) return { ...opts, count: num };
  }
  return opts;
}
