// Small rules for the contacts area: ID format, name length, default name, which character the initial avatar uses, whether something looks like an email.
// Pure functions, testable in Node (people/format.test.ts). Screen specs: profile-setup and contact-add.

/** Account ID, device ID, request ID: prefix + 24 lowercase hex digits */
export const ACCOUNT_ID = /^a_[a-f0-9]{24}$/;
export const DEVICE_ID = /^d_[a-f0-9]{24}$/;
export const REQUEST_ID = /^req_[a-f0-9]{24}$/;

/** A name is at most 20 characters. Counted by visible characters, not by encoded length (an emoji or a rare character counts as one). */
export const NAME_MAX = 20;

export function nameLength(name: string): number {
  return Array.from(name.trim()).length;
}

export type NameCheck = 'ok' | 'empty' | 'too_long';
export function checkName(name: string): NameCheck {
  const n = nameLength(name);
  if (n === 0) return 'empty';
  if (n > NAME_MAX) return 'too_long';
  return 'ok';
}

/** Tidy before storing: strip surrounding whitespace, collapse runs of whitespace in the middle into one, remove control characters (newline, tab) */
export function cleanName(name: string): string {
  // eslint-disable-next-line no-control-regex
  return name.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
}

/** The relay email Apple "Hide My Email" gives: the part before @ is a string of gibberish, so it is not used as a name */
export function isHiddenAppleEmail(email: string | null | undefined): boolean {
  return !!email && /@privaterelay\.appleid\.com$/i.test(email.trim());
}

export function emailPrefix(email: string | null | undefined): string {
  if (!email) return '';
  const at = email.indexOf('@');
  return (at > 0 ? email.slice(0, at) : email).trim();
}

/**
 * The name pre-filled for the "What's your name" screen, and which line of small text under the name field to use:
 * the name from Apple or Google -> the part of the email before @ -> "new friend" for a hidden email (hidden; the UI swaps in the translated text).
 */
export type NameSource = 'apple' | 'google' | 'email' | 'hidden';
export function defaultName(p: { method?: 'email' | 'apple' | 'google'; email?: string | null; providerName?: string | null }): { name: string; source: NameSource } {
  const given = cleanName(p.providerName ?? '');
  if (given && (p.method === 'apple' || p.method === 'google')) return { name: Array.from(given).slice(0, NAME_MAX).join(''), source: p.method };
  if (isHiddenAppleEmail(p.email)) return { name: '', source: 'hidden' };
  const prefix = emailPrefix(p.email);
  if (prefix) return { name: Array.from(prefix).slice(0, NAME_MAX).join(''), source: 'email' };
  return { name: '', source: 'hidden' };
}

/** Which character goes in the initial circle: the first character of the name (uppercase for English); if the name is empty, the first character of the email; if neither, a dot */
export function initialOf(name: string | null | undefined, email?: string | null): string {
  const src = cleanName(name ?? '') || emailPrefix(email);
  const first = Array.from(src)[0];
  return first ? first.toUpperCase() : '·';
}

/**
 * The name shown for a contact: nickname -> the name the peer gave contacts to see (readable only once the profile key arrives with contact.hello)
 * -> the public profile name (people from the web) -> the part of the email before @.
 */
export function displayName(c: { remark?: string | null; name?: string | null; publicName?: string | null; email?: string | null }): string {
  return cleanName(c.remark ?? '') || cleanName(c.name ?? '') || cleanName(c.publicName ?? '') || emailPrefix(c.email) || '·';
}

/** Whether it looks like an email: one @, text on both sides, and a dot after it. It does not check whether the person exists here (the server would not say either). */
export function isEmail(raw: string): boolean {
  const s = raw.trim();
  return s.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@.]{2,}$/.test(s);
}

export function normEmail(raw: string): string {
  return raw.trim().toLowerCase();
}
