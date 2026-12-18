// Dark or light:
// "Me > Settings > Display" has three choices: follow system (default) / light / dark. Pure functions, tested in Node; saving, reading and switching are in appearance.ts.

export type Look = 'system' | 'light' | 'dark';
export type Scheme = 'light' | 'dark';

export const LOOKS: Look[] = ['system', 'light', 'dark'];

export function isLook(v: string | null | undefined): v is Look {
  return v === 'system' || v === 'light' || v === 'dark';
}

/**
 * Whether to draw dark or light now.
 * - Chose light or dark: draw as chosen at once, without waiting for the system to finish switching (switches immediately on choosing).
 * - Follow system: use what the system reports; when the system cannot report for a moment (on switching back to "follow system" React Native first reports 'unspecified',
 *   and if the phone was already the same kind the system will not report again), use the last one reported: at that point it equals the phone's current look.
 */
export function resolveScheme(look: Look, sys: string | null | undefined, last: Scheme): Scheme {
  if (look !== 'system') return look;
  return sys === 'dark' || sys === 'light' ? sys : last;
}

/** The value handed to the system: follow system is 'unspecified' (removes what the app set itself) */
export const nativeScheme = (look: Look): 'light' | 'dark' | 'unspecified' => (look === 'system' ? 'unspecified' : look);
