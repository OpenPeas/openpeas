//! Where this computer keeps its contact keys (architecture-people 4.1): its own two device keys,
//! and, once it has them, the account's three (the account key's private half, the profile key, the
//! claim key). Beside the pairing keys: in the macOS keychain for the app, in a 600 file for tests
//! and development (as `pairing::store::KeyFiles`). The computer has no Face ID to put in front of
//! the account key (4.4 says so: only the phone's is behind it).

use pocketpane_crypto::people::{b64, box_public, key32, random32, sign_public};
use serde_json::{Value, json};
use std::path::{Path, PathBuf};

/// The account's keys, held by every device of the account that does contacts.
#[derive(Clone, PartialEq, Eq)]
pub struct AccountSecrets {
    /// Ed25519, signs the device list.
    pub sign_priv: [u8; 32],
    /// Seals the name and picture contacts see.
    pub profile_key: [u8; 32],
    /// Makes `ask_ref` (only my own devices have it).
    pub claim_key: [u8; 32],
}

impl AccountSecrets {
    /// New random ones: this computer is the account's first device for contacts.
    pub fn generate() -> Result<AccountSecrets, String> {
        Ok(AccountSecrets {
            sign_priv: random32().map_err(|e| e.to_string())?,
            profile_key: random32().map_err(|e| e.to_string())?,
            claim_key: random32().map_err(|e| e.to_string())?,
        })
    }
    /// The account key's public half, base64.
    pub fn sign_pub_b64(&self) -> String {
        b64(&sign_public(&self.sign_priv))
    }
}

impl std::fmt::Debug for AccountSecrets {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("AccountSecrets(…)")
    }
}

/// This computer's contact keys.
#[derive(Clone)]
pub struct Secrets {
    /// The device they belong to (the pairing identity's id): another id, other keys.
    pub device_id: String,
    /// X25519: what others seal to.
    pub box_priv: [u8; 32],
    /// Ed25519: signs every envelope this computer sends.
    pub sign_priv: [u8; 32],
    /// The account's, once this computer has them.
    pub account: Option<AccountSecrets>,
    /// What the account keys are: none, in use; [`UNREGISTERED`]: made here as the first device,
    /// not taken by the server yet (the same one is offered again); [`STALE`]: my list is signed
    /// with another key now, kept until the new one comes.
    pub account_note: Option<String>,
}

/// [`Secrets::account_note`]: made here, not registered yet.
pub const UNREGISTERED: &str = "unregistered";
/// [`Secrets::account_note`]: no longer the list's key.
pub const STALE: &str = "stale";

impl std::fmt::Debug for Secrets {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(
            f,
            "Secrets({}, account: {})",
            self.device_id,
            self.account.is_some()
        )
    }
}

impl Secrets {
    /// New device keys for `device_id`, no account keys yet.
    pub fn generate(device_id: &str) -> Result<Secrets, String> {
        Ok(Secrets {
            device_id: device_id.into(),
            box_priv: random32().map_err(|e| e.to_string())?,
            sign_priv: random32().map_err(|e| e.to_string())?,
            account: None,
            account_note: None,
        })
    }
    /// The X25519 public key, base64.
    pub fn box_pub_b64(&self) -> String {
        b64(&box_public(&self.box_priv))
    }
    /// The Ed25519 public key, base64.
    pub fn sign_pub_b64(&self) -> String {
        b64(&sign_public(&self.sign_priv))
    }

    fn to_json(&self) -> Value {
        let mut v = json!({
            "v": 1, "device_id": self.device_id,
            "box_priv": b64(&self.box_priv), "sign_priv": b64(&self.sign_priv),
        });
        if let Some(a) = &self.account {
            v["account"] = json!({
                "sign_priv": b64(&a.sign_priv), "profile_key": b64(&a.profile_key), "claim_key": b64(&a.claim_key),
            });
            if let Some(n) = &self.account_note {
                v["account_note"] = json!(n);
            }
        }
        v
    }

    fn from_json(v: &Value) -> Result<Secrets, String> {
        let k = |v: &Value, name: &str| {
            v.get(name)
                .and_then(Value::as_str)
                .and_then(key32)
                .ok_or(format!("contact keys: no {name}"))
        };
        let account = match v.get("account") {
            Some(a) if a.is_object() => Some(AccountSecrets {
                sign_priv: k(a, "sign_priv")?,
                profile_key: k(a, "profile_key")?,
                claim_key: k(a, "claim_key")?,
            }),
            _ => None,
        };
        Ok(Secrets {
            device_id: v
                .get("device_id")
                .and_then(Value::as_str)
                .ok_or("contact keys: no device_id")?
                .into(),
            box_priv: k(v, "box_priv")?,
            sign_priv: k(v, "sign_priv")?,
            account_note: account.as_ref().and(
                v.get("account_note")
                    .and_then(Value::as_str)
                    .map(String::from),
            ),
            account,
        })
    }
}

/// Where the keys are kept.
pub trait SecretStore: Send + Sync {
    /// The keys saved, if any.
    fn load(&self) -> Result<Option<Secrets>, String>;
    /// Saves them; when this returns they are kept.
    fn save(&self, s: &Secrets) -> Result<(), String>;
    /// Forgets them (signed out, removed from the account).
    fn forget(&self) -> Result<(), String>;
}

/// In a file, `people-keys.json`, 600 (tests and development; the pairing folder of `keys: files`).
pub struct FileSecrets {
    path: PathBuf,
}

impl FileSecrets {
    /// `people-keys.json` in `dir`.
    pub fn new(dir: &Path) -> FileSecrets {
        FileSecrets {
            path: dir.join("people-keys.json"),
        }
    }
}

impl SecretStore for FileSecrets {
    fn load(&self) -> Result<Option<Secrets>, String> {
        match std::fs::read_to_string(&self.path) {
            Ok(t) => {
                let v: Value = serde_json::from_str(&t).map_err(|e| e.to_string())?;
                Secrets::from_json(&v).map(Some)
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
            Err(e) => Err(e.to_string()),
        }
    }

    fn save(&self, s: &Secrets) -> Result<(), String> {
        use std::io::Write;
        use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
        if let Some(d) = self.path.parent() {
            std::fs::create_dir_all(d).map_err(|e| e.to_string())?;
        }
        let tmp = self.path.with_extension("json.tmp");
        let mut f = std::fs::OpenOptions::new()
            .create(true)
            .write(true)
            .truncate(true)
            .mode(0o600)
            .open(&tmp)
            .map_err(|e| e.to_string())?;
        f.write_all(s.to_json().to_string().as_bytes())
            .map_err(|e| e.to_string())?;
        f.sync_all().map_err(|e| e.to_string())?;
        std::fs::set_permissions(&tmp, std::fs::Permissions::from_mode(0o600))
            .map_err(|e| e.to_string())?;
        std::fs::rename(&tmp, &self.path).map_err(|e| e.to_string())
    }

    fn forget(&self) -> Result<(), String> {
        match std::fs::remove_file(&self.path) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e.to_string()),
            _ => Ok(()),
        }
    }
}

/// In the macOS keychain, one generic password item (`CouchShip` / `people-keys`), beside the
/// pairing identity's.
#[cfg(target_os = "macos")]
pub struct KeychainSecrets {
    service: String,
    account: String,
}

#[cfg(target_os = "macos")]
impl KeychainSecrets {
    /// The item `service` / `account`.
    pub fn new(service: &str, account: &str) -> KeychainSecrets {
        KeychainSecrets {
            service: service.into(),
            account: account.into(),
        }
    }
}

#[cfg(target_os = "macos")]
impl SecretStore for KeychainSecrets {
    fn load(&self) -> Result<Option<Secrets>, String> {
        use security_framework::passwords::get_generic_password;
        let bytes = match get_generic_password(&self.service, &self.account) {
            Ok(b) => b,
            Err(e) if e.code() == -25300 => return Ok(None), // errSecItemNotFound
            Err(e) => return Err(e.to_string()),
        };
        let v: Value = serde_json::from_slice(&bytes).map_err(|e| e.to_string())?;
        Secrets::from_json(&v).map(Some)
    }

    fn save(&self, s: &Secrets) -> Result<(), String> {
        use security_framework::passwords::set_generic_password;
        set_generic_password(
            &self.service,
            &self.account,
            s.to_json().to_string().as_bytes(),
        )
        .map_err(|e| e.to_string())
    }

    fn forget(&self) -> Result<(), String> {
        use security_framework::passwords::delete_generic_password;
        match delete_generic_password(&self.service, &self.account) {
            Err(e) if e.code() != -25300 => Err(e.to_string()),
            _ => Ok(()),
        }
    }
}

/// In memory (tests).
#[derive(Default)]
pub struct MemorySecrets(std::sync::Mutex<Option<Value>>);

impl SecretStore for MemorySecrets {
    fn load(&self) -> Result<Option<Secrets>, String> {
        let g = self.0.lock().unwrap_or_else(|e| e.into_inner());
        g.as_ref().map(Secrets::from_json).transpose()
    }
    fn save(&self, s: &Secrets) -> Result<(), String> {
        *self.0.lock().unwrap_or_else(|e| e.into_inner()) = Some(s.to_json());
        Ok(())
    }
    fn forget(&self) -> Result<(), String> {
        *self.0.lock().unwrap_or_else(|e| e.into_inner()) = None;
        Ok(())
    }
}

// ---------------------------------------------------------------- sending numbers kept ahead

/// How many running numbers are kept ahead in the keychain at a time (protocol-people 6,
/// "send numbers never go backwards"; the phone's `SEQ_BLOCK`).
pub const SEQ_BLOCK: u64 = 100;

/// Where the end of each block of running numbers is kept, beside the keys and not in the ledger:
/// a ledger lost (deleted, rebuilt) goes on from there instead of starting at 1 again. The keys of
/// the map are `sha256("{my account}|{to account}")` in hex, so no contact's account id is in it
/// (as the phone).
pub trait SeqVault: Send + Sync {
    /// What is kept (empty when nothing).
    fn load(&self) -> Result<std::collections::BTreeMap<String, u64>, String>;
    /// Keeps it; when this returns it is kept.
    fn save(&self, m: &std::collections::BTreeMap<String, u64>) -> Result<(), String>;
}

/// The key of a pair in a [`SeqVault`].
pub fn seq_key(me: &str, to: &str) -> String {
    use sha2::Digest;
    let d = sha2::Sha256::digest(format!("{me}|{to}").as_bytes());
    d.iter().map(|b| format!("{b:02x}")).collect()
}

fn seq_map(v: &Value) -> std::collections::BTreeMap<String, u64> {
    v.as_object()
        .map(|m| {
            m.iter()
                .filter_map(|(k, v)| Some((k.clone(), v.as_u64()?)))
                .collect()
        })
        .unwrap_or_default()
}

/// In a file, `people-seq.json`, 600 (tests and development; beside [`FileSecrets`]).
pub struct FileSeqVault {
    path: PathBuf,
}

impl FileSeqVault {
    /// `people-seq.json` in `dir`.
    pub fn new(dir: &Path) -> FileSeqVault {
        FileSeqVault {
            path: dir.join("people-seq.json"),
        }
    }
}

impl SeqVault for FileSeqVault {
    fn load(&self) -> Result<std::collections::BTreeMap<String, u64>, String> {
        match std::fs::read_to_string(&self.path) {
            Ok(t) => Ok(seq_map(
                &serde_json::from_str(&t).map_err(|e| e.to_string())?,
            )),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Default::default()),
            Err(e) => Err(e.to_string()),
        }
    }

    fn save(&self, m: &std::collections::BTreeMap<String, u64>) -> Result<(), String> {
        use std::io::Write;
        use std::os::unix::fs::OpenOptionsExt;
        if let Some(d) = self.path.parent() {
            std::fs::create_dir_all(d).map_err(|e| e.to_string())?;
        }
        let tmp = self.path.with_extension("json.tmp");
        let mut f = std::fs::OpenOptions::new()
            .create(true)
            .write(true)
            .truncate(true)
            .mode(0o600)
            .open(&tmp)
            .map_err(|e| e.to_string())?;
        f.write_all(json!(m).to_string().as_bytes())
            .map_err(|e| e.to_string())?;
        f.sync_all().map_err(|e| e.to_string())?;
        std::fs::rename(&tmp, &self.path).map_err(|e| e.to_string())
    }
}

/// In the macOS keychain, its own generic password item (`CouchShip` / `people-seq`), beside the
/// keys' item.
#[cfg(target_os = "macos")]
pub struct KeychainSeqVault {
    service: String,
    account: String,
}

#[cfg(target_os = "macos")]
impl KeychainSeqVault {
    /// The item `service` / `account`.
    pub fn new(service: &str, account: &str) -> KeychainSeqVault {
        KeychainSeqVault {
            service: service.into(),
            account: account.into(),
        }
    }
}

#[cfg(target_os = "macos")]
impl SeqVault for KeychainSeqVault {
    fn load(&self) -> Result<std::collections::BTreeMap<String, u64>, String> {
        use security_framework::passwords::get_generic_password;
        match get_generic_password(&self.service, &self.account) {
            Ok(b) => Ok(seq_map(
                &serde_json::from_slice(&b).map_err(|e| e.to_string())?,
            )),
            Err(e) if e.code() == -25300 => Ok(Default::default()), // errSecItemNotFound
            Err(e) => Err(e.to_string()),
        }
    }

    fn save(&self, m: &std::collections::BTreeMap<String, u64>) -> Result<(), String> {
        use security_framework::passwords::set_generic_password;
        set_generic_password(
            &self.service,
            &self.account,
            json!(m).to_string().as_bytes(),
        )
        .map_err(|e| e.to_string())
    }
}

/// In memory (tests); clones share it (a keychain that outlives the ledger).
#[derive(Default, Clone)]
pub struct MemorySeqVault(
    pub std::sync::Arc<std::sync::Mutex<std::collections::BTreeMap<String, u64>>>,
);

impl SeqVault for MemorySeqVault {
    fn load(&self) -> Result<std::collections::BTreeMap<String, u64>, String> {
        Ok(self.0.lock().unwrap_or_else(|e| e.into_inner()).clone())
    }
    fn save(&self, m: &std::collections::BTreeMap<String, u64>) -> Result<(), String> {
        *self.0.lock().unwrap_or_else(|e| e.into_inner()) = m.clone();
        Ok(())
    }
}
