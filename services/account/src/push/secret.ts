// Safety net for Dynamic Island pushes (BE-68): the server checks again for anything that looks like a key, password or token in the plaintext handed over by the computer.
// Within the checked range (the first MATCH_MAX characters, everything pushed is inside it) it is no looser than looksSecret in the phone's apps/mobile/src/liveactivity/state.ts:
// its rules are all copied over, rewritten so they do not backtrack heavily (the server does not depend on apps/), plus a few more. When the phone's rules change, add them here too.
// When unsure, treat it as a secret: a false positive only costs an "Allow" button, a miss sends a secret to Apple. How many misses and false positives there are has not been measured.
//
// Performance (ReDoS): Node is single-threaded, and one regex backtracking on a long input would hang the whole service. So
//   1. only the first MATCH_MAX characters (by code point) are looked at (at most 200 characters are pushed; the checked range is longer than the truncation);
//   2. every rule is linear: no `.*` between two parts (done in two steps instead: first find the command name, then look for the argument in the second half),
//      long-string rules use lookbehind to try only from the start of a string, and adjacent quantifiers do not overlap. services/account/test/be-68-live-activity.test.ts
//      times each rule against a 4 KB pathological input.

/** When checking for secrets, the original and the cleaned text are each looked at only for this many characters (by code point) */
export const MATCH_MAX = 512

export type SecretRule = { name: string; test: (s: string) => boolean }
const re = (name: string, r: RegExp): SecretRule => ({ name, test: (s) => r.test(s) })
/** First find the command name (first occurrence), then look for the argument after it. Equivalent to `name.*argument`, but linear */
const after = (name: string, cmd: RegExp, rest: RegExp): SecretRule => ({
  name,
  test: (s) => {
    const m = cmd.exec(s)
    return !!m && rest.test(s.slice(m.index + m[0].length))
  },
})
/** Finds each match of the g regex and checks whether group 1 holds a keyword (what follows is written as a lookahead so the start of the next word is not consumed) */
const named = (name: string, g: RegExp, kw: RegExp): SecretRule => ({
  name,
  test: (s) => {
    for (const m of s.matchAll(g)) if (kw.test(m[1])) return true
    return false
  },
})

// ---- Rules for the value itself: used for command, description, task name, options and the latest task name ----
const VALUE_RULES: SecretRule[] = [
  // Token prefixes of common services
  re('sk- pk- rk-', /\b(sk|pk|rk)-[A-Za-z0-9_-]{8}/),
  re('sk_live_', /\bsk_(live|test)_[A-Za-z0-9]{8}/),
  re('gh*_', /\bgh[pousr]_[A-Za-z0-9]{16}/),
  re('github_pat_', /\bgithub_pat_[A-Za-z0-9_]{16}/),
  re('glpat-', /\bglpat-[A-Za-z0-9_-]{12}/),
  re('xox*-', /\bxox[abposr]-[A-Za-z0-9-]{8}/),
  re('AKIA', /\bAKIA[0-9A-Z]{12}/),
  re('AIza', /\bAIza[0-9A-Za-z_-]{20}/),
  re('npm_', /\bnpm_[A-Za-z0-9]{20}/),
  re('hvs.', /\bhv[sbr]\.[A-Za-z0-9_-]{8}/),
  re('dop_v1_', /\bdo[por]_v1_[A-Za-z0-9]{8}/),
  // JWT: as wide as the phone's \beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,} (-eyJ also counts), written linearly:
  // look at one run at a time (a run = consecutive [A-Za-z0-9_-]); in a run, the first eyJ on a word boundary is followed by at least 8 characters, and the run is followed immediately by "." and 8 characters
  {
    name: 'JWT',
    test: (s) => {
      for (const m of s.matchAll(/[A-Za-z0-9_-]+/g)) {
        const run = m[0]
        const b = /(?:^|-)eyJ/.exec(run)
        if (!b) continue
        const after = b.index + (run[b.index] === '-' ? 1 : 0) + 3
        if (run.length - after < 8) continue
        const end = (m.index ?? 0) + run.length
        if (s[end] === '.' && /^[A-Za-z0-9_-]{8}/.test(s.slice(end + 1, end + 9))) return true
      }
      return false
    },
  },
  // Same as the phone (in [A-Z ]* the - stops it, parts do not overlap, so it is linear)
  re('PRIVATE KEY', /-----BEGIN [A-Z ]*PRIVATE KEY-----/),
  // Authorization header, Cookie header
  re('authorization:', /\bauthorization ?:/i),
  re('bearer', /\bbearer [A-Za-z0-9._~+/=-]{8}/i),
  re('x-api-key:', /\bx-api-key ?:/i),
  re('cookie:', /\bcookie ?:/i),
  // Password in a URL (the user name may be empty). As wide as the phone's [a-z][a-z0-9+.-]*:// : "the run before :// contains a letter" is equivalent to
  // "after the last letter there is only [0-9+.-]"; written this way each letter looks ahead only up to the next letter, so it is linear
  re('scheme://user:pass@', /[a-z][0-9+.-]*:\/\/[^\s/:@]*:[^\s/@]+@/i),
  // Assignments whose name contains password, secret, token, key: PASSWORD=..., "token": "...", api-key=... (tried only from the start of a name)
  named(
    'assignment with a password-like name',
    /(?<![\w-])([\w-]+)(?=["']? ?[=:])/g,
    /pass(word|wd)?|pwd|secret|token|api[_-]?key|apikey|access[_-]?key|private[_-]?key|credentials?|auth[_-]?token/i,
  ),
  re('*_KEY=', /[A-Za-z0-9]_KEY["']? ?[=:]/),
  re('aws_secret_access_key value', /\baws_(secret_access_key|session_token)\b ?[=:]? ?[^\s=:]/i),
  re('hooks.slack.com', /hooks\.slack\.com\/services\//i),
  // A long random-looking run (32 or more, with both letters and digits; no /): tried only from the start of a run, the lookahead scans only that run
  re('long string', /(?<![A-Za-z0-9+_=-])(?=[A-Za-z0-9+_=-]*[0-9])(?=[A-Za-z0-9+_=-]*[A-Za-z])[A-Za-z0-9+_=-]{32}/),
  // Long base64 run containing / (with upper case, lower case and digits)
  re(
    'long string with /',
    /(?<![A-Za-z0-9+/=_-])(?=[A-Za-z0-9+/=_-]*[0-9])(?=[A-Za-z0-9+/=_-]*[a-z])(?=[A-Za-z0-9+/=_-]*[A-Z])[A-Za-z0-9+/=_-]{32}/,
  ),
]

// ---- Rules for command syntax: used only on the command (cmd). Description and task name are plain language; something like "fix token refresh" must not count ----
const COMMAND_RULES: SecretRule[] = [
  re('--password value', /--?(pass(word|wd)?|secret|token|api[_-]?key|apikey|access[_-]?key|auth|credentials?)[\s=]\S/i),
  re('--passphrase value', /--passphrase[\s=]\S/i),
  re('--from-literal=name=value', /--from-literal=[^\s=]*=\S/),
  after('mysql*, mariadb* -pVALUE', /\b(mysql|mariadb)\w*/, /\s-p\S/),
  after('sshpass -p', /\bsshpass\b/, /\s-p ?\S/),
  // As wide as the phone's \s(-u|--user)\s+\S+:\S+, and -u directly followed without a space also counts
  after('curl -u user:pass', /\bcurl\b/, /\s(-u|--user) ?\S+:\S/),
  after('curl -b', /\bcurl\b/, /\s(-b|--cookie)[\s=]?\S/),
  {
    name: 'docker login -p',
    test: (s) => {
      const d = /\bdocker\b/.exec(s)
      if (!d) return false
      const rest = s.slice(d.index + d[0].length)
      const l = /\blogin\b/.exec(rest)
      return !!l && /\s-p[\s=]?[^\s-]/.test(rest.slice(l.index + l[0].length))
    },
  },
  after('redis-cli -a', /\bredis-cli\b/, /\s-a ?\S/),
  after('mongo -p', /\bmongo(sh)?\b/, /\s-p[\s=]?[^\s-]/),
  after('sudo -S', /\bsudo\b/, /\s-[A-Za-z]*S/),
  after('htpasswd -b', /\bhtpasswd\b/, /\s-[A-Za-z]*b/),
  after('zip -P', /\b(un)?zip\b/, /\s-P ?\S/),
  after('7z -p', /\b7z\w*/, /\s-p\S/),
  after('openssl -k', /\bopenssl\b/, /\s-(k|pass|passin|passout)[\s=]?\S/),
  re('-U user%password', /\s-U ?[^\s%]+%\S/),
  // ---- General rules (better a false positive) ----
  // Long option whose name contains token, key, secret, pass followed by a value: tried only from the start of an option
  named('--*token* value', /(?<![\w-])--([\w-]+)(?=[ =][^\s-])/g, /token|key|secret|pass/i),
  // Any user:pass@host (no protocol, user name may be empty): split on whitespace and quotes, take the part after the last = in each piece, compare from the start
  {
    name: 'user:pass@host',
    test: (s) => {
      for (const part of s.split(/[\s'"]/)) {
        const tail = part.slice(part.lastIndexOf('=') + 1)
        if (/^[^/:@]*:[^/@]+@[\w.-]/.test(tail)) return true
      }
      return false
    },
  },
]

// ---- Three general rules used only on the command (cmd): they would also treat plain language ("fix token refresh", "test the -p parameter", "echo something | look") as secrets ----
const CMD_ONLY_RULES: SecretRule[] = [
  // echo, printf, <<< hand a value to a command after the pipe (the kind that reads a password from stdin): most conservative, any occurrence counts
  after('echo … |', /\b(echo|printf)\b|<<</, /\|/),
  // Short options -p -P -k -a -t -b directly followed, or followed after a space by a value not starting with - (mkdir -p dir and ls -a src also count)
  re('short option -p -k -a -t -b value', /(^|\s)-[pPkatb][\s=]?[^\s-]/),
  // A word whose name contains pass, pwd, token, secret, key, auth, credential, followed after a space by a value:
  // set -gx DB_PASSWORD x、npm config set _authToken x、git config github.token x、docker run -e POSTGRES_PASSWORD x
  named('word with a password-like name followed by a value', /(?<![\w.-])([\w.-]+)(?= [^\s-])/g, /pass|pwd|token|secret|key|auth|credential/i),
]

/** For plain-language fields (description, task name, options, latest task name): all the phone's rules + the ones the server adds, only without the three above */
export const TEXT_RULES: readonly SecretRule[] = [...VALUE_RULES, ...COMMAND_RULES]
/** All rules (for the command; the test times each rule) */
export const SECRET_RULES: readonly SecretRule[] = [...TEXT_RULES, ...CMD_ONLY_RULES]

// Before checking: first truncate to the first MATCH_MAX characters by code point; then look at two forms, and either one matching counts:
//   1. the original (only whitespace merged into one space): the phone checks the original, and the server checks the original too, so it is no looser than the phone;
//   2. with invisible characters removed (Cf class including U+200D, U+200B, U+FEFF, variation selectors, a few filler characters that render as blank), NFKC applied (full-width letters become half-width),
//      removed once more, whitespace merged into one space. No truncation after NFKC (one character expands to at most 18, and the rules are linear).
//      This stops an invisible character in the middle of a key prefix from defeating a rule.
// Used only for the judgment; the displayed text is not affected.
const HIDDEN = /[\p{Cf}\p{Variation_Selector}\u115f\u1160\u3164\uffa0\u17b4\u17b5\u2800]|\u034f/gu
function forms(s: string): string[] {
  const head = Array.from(s.slice(0, MATCH_MAX * 2))
    .slice(0, MATCH_MAX)
    .join('')
  const raw = head.replace(/\s+/g, ' ')
  const norm = head.replace(HIDDEN, '').normalize('NFKC').replace(HIDDEN, '').replace(/\s+/g, ' ')
  return raw === norm ? [raw] : [raw, norm]
}
/** The second form (for tests) */
export function forMatching(s: string): string {
  const f = forms(s)
  return f[f.length - 1]
}

/** Command (top.cmd): all rules */
export function looksSecret(s: string): boolean {
  return forms(s).some((m) => SECRET_RULES.some((r) => r.test(m)))
}

/** Description, task name, options, latest task name: everything except the three general rules used only for the command (no looser than the phone) */
export function looksSecretText(s: string): boolean {
  return forms(s).some((m) => TEXT_RULES.some((r) => r.test(m)))
}

// Option width: a CJK character counts 2, others 1 (same as textWidth in state.ts)
const WIDE = /[ᄀ-ᅟ⺀-꓏가-힣豈-﫿︰-﹏＀-｠￠-￦]/u

export function textWidth(s: string): number {
  let w = 0
  for (const ch of s) w += WIDE.test(ch) ? 2 : 1
  return w
}
