//! What must never go out to another person (architecture 6.5), in one place for both sides of a
//! matter: nothing like a secret, no path of this computer. The sender's side ([`crate::ask_send`])
//! and the taker's ([`crate::ask_take`]) look at everything they send by themselves with these.

use serde_json::Value;
use std::path::Path;
use std::sync::OnceLock;

fn rules() -> &'static Vec<regex::Regex> {
    static R: OnceLock<Vec<regex::Regex>> = OnceLock::new();
    R.get_or_init(|| {
        // As services/account/src/push/secret.ts (its value rules); change them together. Word edges
        // count ASCII only (`(?-u:\b)`): a key right after a Chinese character starts a word too.
        [
            r"(?-u:\b)(?:sk|pk|rk)-[A-Za-z0-9_-]{8}",
            r"(?-u:\b)sk_(?:live|test)_[A-Za-z0-9]{8}",
            r"(?-u:\b)gh[pousr]_[A-Za-z0-9]{16}",
            r"(?-u:\b)github_pat_[A-Za-z0-9_]{16}",
            r"(?-u:\b)glpat-[A-Za-z0-9_-]{12}",
            r"(?-u:\b)xox[abposr]-[A-Za-z0-9-]{8}",
            r"(?-u:\b)AKIA[0-9A-Z]{12}",
            r"(?-u:\b)AIza[0-9A-Za-z_-]{20}",
            r"(?-u:\b)npm_[A-Za-z0-9]{20}",
            r"(?-u:\b)hv[sbr]\.[A-Za-z0-9_-]{8}",
            r"(?-u:\b)do[por]_v1_[A-Za-z0-9]{8}",
            r"(?-u:\b)eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8}",
            r"-----BEGIN [A-Z ]*PRIVATE KEY-----",
            r"(?i)(?-u:\b)authorization ?[:：]",
            r"(?i)(?-u:\b)bearer [A-Za-z0-9._~+/=-]{8}",
            r"(?i)(?-u:\b)x-api-key ?[:：]",
            r"(?i)(?-u:\b)cookie ?[:：] ?\S+=",
            r"(?i)[a-z][a-z0-9+.-]*://[^\s/:@]*:[^\s/@]+@",
            r"(?i)hooks\.slack\.com/services/",
            r#"(?i)[\w-]*(?:pass(?:word|wd)?|pwd|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|credentials?)[\w-]*["']? ?[=:：] ?["']?[A-Za-z0-9+/_.!@#$%^&*-]{6}"#,
            r#"[A-Z0-9]_KEY["']? ?[=:：] ?\S"#,
            r#"(?i)(?-u:\b)(?:password|passwd|passcode|pwd) +(?:is +)?["']?(?:[!-~]{0,20}[0-9][!-~]{3}|[!-~]{3,20}[0-9])"#,
        ]
        .iter()
        // Said in Chinese (only here: the push rules look at names and commands).
        .chain(crate::i18n::outgoing::SECRET_RULES_ZH.iter())
        .filter_map(|r| regex::Regex::new(r).ok())
        .collect()
    })
}

/// Whether a text holds something like a key, a token or a password.
/// When in doubt, yes: the person looks before it goes.
pub fn looks_secret(s: &str) -> bool {
    if rules().iter().any(|r| r.is_match(s)) {
        return true;
    }
    let mixed = |w: &str| {
        w.bytes().any(|b| b.is_ascii_digit()) && w.bytes().any(|b| b.is_ascii_alphabetic())
    };
    // A long run that reads like chance. Names with dashes and paths are made of short words.
    s.split(|c: char| !(c.is_ascii_alphanumeric() || "+_=-".contains(c)))
        .filter(|w| w.len() >= 32 && mixed(w))
        .any(|w| {
            w.split(['-', '_'])
                .any(|part| part.len() >= 20 && mixed(part))
        })
}

/// A file never sent nor shown to the checking AI, whatever is in it.
pub fn secret_file(p: &Path) -> bool {
    let n = p
        .file_name()
        .map(|n| n.to_string_lossy().to_lowercase())
        .unwrap_or_default();
    n.starts_with(".env")
        || n.starts_with("id_rsa")
        || n.starts_with("id_ed25519")
        || n.starts_with("credentials")
        || [
            ".pem",
            ".key",
            ".p12",
            ".pfx",
            ".keychain",
            ".keystore",
            ".p8",
        ]
        .iter()
        .any(|x| n.ends_with(x))
}

/// A path of this computer, wherever it starts (after a Chinese character or a colon of either
/// width too); one inside a web address or relative to the project is not. The same rule as the
/// plugin's `absolutePath` (plugin/src/people.ts); change them together.
pub fn absolute(s: &str) -> bool {
    static R: OnceLock<Option<regex::Regex>> = OnceLock::new();
    R.get_or_init(|| {
        regex::Regex::new(
            r"(?i:file://)|(?:^|[^A-Za-z0-9_.\-/~])(?:/(?:Users|home|private|var|tmp|Volumes|opt|etc|System|Library|Applications|root|usr)(?:/|$)|~/)",
        )
        .ok()
    })
    .as_ref()
    .is_none_or(|r| r.is_match(s))
}

/// A place that leaves the task's folder upwards: `../other/a.ts`, `src/../../a.ts`.
pub fn climbs(s: &str) -> bool {
    static R: OnceLock<Option<regex::Regex>> = OnceLock::new();
    R.get_or_init(|| regex::Regex::new(r"(?:^|[^A-Za-z0-9_.])\.\.(?:[/\\]|$)").ok())
        .as_ref()
        .is_none_or(|r| r.is_match(s))
}

/// Every string of what would go out, looked at (architecture 6.5): nothing like a secret, no path
/// of this computer. The whole thing as it is sent, so no field can be forgotten.
pub fn json_problem(v: &Value) -> Option<&'static str> {
    fn each<'a>(v: &'a Value, f: &mut dyn FnMut(&'a str)) {
        match v {
            Value::String(s) => f(s),
            Value::Array(a) => a.iter().for_each(|x| each(x, f)),
            Value::Object(m) => m.iter().for_each(|(k, x)| {
                f(k);
                each(x, f);
            }),
            _ => {}
        }
    }
    let (mut secret, mut path) = (false, false);
    each(v, &mut |s| {
        secret |= looks_secret(s);
        path |= absolute(s);
    });
    if secret {
        Some("looks_like_secret")
    } else if path {
        Some("absolute_path")
    } else {
        None
    }
}
