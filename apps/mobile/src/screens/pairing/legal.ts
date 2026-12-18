// Addresses of the privacy policy, terms of use, and source code. Pure functions, runnable in Node tests.

/**
 * Terms version number: sent with requests that create an account (email/verify sign-up, first Apple or Google sign-in), and the server records it only when creating an account
 * (terms_version). Add 1 when https://openpeas.com/legal/terms is revised.
 */
// Raised to 2: the terms added a zero-tolerance clause (zero tolerance for harassment, indecent or deceptive content and those who post it, reports handled within 24 hours),
// old accounts tick agree on the "What's your name?" screen the first time they enter Contacts (the server currentTermsVersion must be synced to 2).
export const TERMS_VERSION = 2;

/**
 * The address of the public repository. The repository is not public yet, so it is null for now:
 * then the sign-in page does not show the line "Free and open source" and "Privacy and open source >", and the privacy-and-open-source page cannot be entered; "By signing in you agree..." is still shown as usual.
 * On the day it goes public only this line changes.
 */
export const REPO_URL: string | null = null;

export const OFFICIAL_SITE = 'https://openpeas.com';

/** Only https addresses are accepted (the server config comes from outside, other protocols are not opened). */
function httpsOrNull(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const s = v.trim();
  return /^https:\/\/[^\s/]+/i.test(s) ? s : null;
}

/** Other pages of the website (home, FAQ): when the app language is Chinese use the /zh page, otherwise the English page (the website only has Chinese and English). The legal pages exist in six languages, see legalLangPrefix. */
export function siteLangPrefix(lang: string): string {
  return lang.toLowerCase().startsWith('zh') ? '/zh' : '';
}

const LEGAL_LANGS = ['zh', 'ja', 'ko', 'fr', 'es'];
/** Privacy policy and terms: the website has one per language, open the matching one; languages without one open English */
export function legalLangPrefix(lang: string): string {
  const l = lang.toLowerCase().split(/[-_]/)[0];
  return LEGAL_LANGS.includes(l) ? `/${l}` : '';
}

/**
 * Which address "Privacy policy" and "Terms of use" open: if the current server config has privacy_url or terms_url use it (a self-hosted server fills in its own),
 * if not, or the server config cannot be fetched, use the website page in the matching language.
 */
export function legalUrl(kind: 'privacy' | 'terms', lang: string, config: { privacy_url?: unknown; terms_url?: unknown } | null | undefined): string {
  const fromServer = httpsOrNull(kind === 'privacy' ? config?.privacy_url : config?.terms_url);
  if (fromServer) return fromServer;
  return `${OFFICIAL_SITE}${legalLangPrefix(lang)}/legal/${kind === 'privacy' ? 'privacy-policy' : 'terms'}`;
}

/** Whether the line "Free and open source" and the "Privacy and open source" entry are shown: only if there is a repository address. */
export function showOpenSource(repoUrl: string | null = REPO_URL): boolean {
  return httpsOrNull(repoUrl) !== null;
}

/** The domain used for the line "{domain} · Not an official CouchShip server" on a self-hosted server's sign-in page (the name is written in the other side's config and can be faked, the domain cannot). */
export function serverHost(url: string): string {
  const m = url.trim().match(/^[a-z][a-z0-9+.-]*:\/\/([^/?#\s]+)/i);
  return m ? m[1].toLowerCase() : url;
}
