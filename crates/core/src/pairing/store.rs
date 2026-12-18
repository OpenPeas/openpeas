//! What pairing keeps on this computer: the record (server, name, how far the first run went, which
//! account, the check nonces this computer gave) in `pairing.json`, folder 700 and file 600; and
//! the device id with its two private keys, which never leave this computer: in the macOS keychain
//! ([`Keychain`]), or in files for tests ([`KeyFiles`]).

use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

/// The pairing record, `pairing.json` (the Node version's field names).
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Record {
    /// The account service; none = the default.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub server: Option<String>,
    /// The computer's name.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    /// How far the first run went (1 to 3).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub step: Option<u8>,
    /// "Use it on the computer first": the person chose to use CouchShip on this computer without a phone for
    /// now. The core runs without an account until a phone is connected.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub phone_later: Option<bool>,
    /// A phone scanned the code: this computer is in an account.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub linked: Option<bool>,
    /// Whose account.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub account_email: Option<String>,
    /// Where the login notices were read up to.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub notice_cursor: Option<String>,
    /// Check digits, step 2: request id → the nonce this computer gave (kept before it is sent).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pc_nonces: Option<BTreeMap<String, String>>,
    /// The phones this computer let use it, with their public keys as the server gave them when
    /// the phone scanned or was allowed (C9): what the sync engine encrypts to.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub phones: Option<BTreeMap<String, PhoneKeys>>,
    /// "New phones need my OK", kept on this computer: only the person here changes it; none = on.
    /// The account service's copy is for the phones' wording only, never obeyed.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub require_approval: Option<bool>,
    /// The "Connected" page is still to be closed on the computer. The phone that scanned is connected
    /// at once and the core starts over for it, so the page is kept here.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub joined: Option<super::service::Joined>,
    /// My identity as I last confirmed it (`{records, home}`, architecture-identity 8.1): what a
    /// move is checked against when my server refuses me or is gone.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub me: Option<serde_json::Value>,
    /// Since when (ms) a move was found that could not be followed yet (the ticket not there,
    /// the new server not reached): given up after [`super::service::FOLLOW_GIVE_UP`].
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub follow_since: Option<i64>,
}

/// A phone's public keys and name.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PhoneKeys {
    /// Signing key, base64.
    pub sign_pub: String,
    /// Agreement key, base64.
    pub agree_pub: String,
    /// Its name.
    pub label: String,
}

/// This computer's device identity.
#[derive(Clone)]
pub struct Identity {
    /// Device id, `d_` and 24 hex digits.
    pub id: String,
    /// Ed25519 private key.
    pub sign_priv: [u8; 32],
    /// Its public key, base64.
    pub sign_pub: String,
    /// X25519 private key.
    pub agree_priv: [u8; 32],
    /// Its public key, base64.
    pub agree_pub: String,
}

impl Identity {
    fn from_keys(id: String, sign_priv: [u8; 32], agree_priv: [u8; 32]) -> Identity {
        Identity {
            sign_pub: pocketpane_crypto::pairing::sign_public(&sign_priv),
            agree_pub: STANDARD.encode(pocketpane_crypto::agree_public(&agree_priv)),
            id,
            sign_priv,
            agree_priv,
        }
    }

    /// A new random identity.
    pub fn generate() -> Result<Identity, String> {
        let mut b = [0u8; 12];
        getrandom::fill(&mut b).map_err(|e| e.to_string())?;
        let id = format!(
            "d_{}",
            b.iter().map(|x| format!("{x:02x}")).collect::<String>()
        );
        let sign = pocketpane_crypto::pairing::new_sign_key().map_err(|e| e.to_string())?;
        let agree = pocketpane_crypto::new_agree_priv().map_err(|e| e.to_string())?;
        Ok(Identity::from_keys(id, sign, agree))
    }
}

/// Where the identity is kept.
pub trait Keys: Send + Sync {
    /// The identity, if there is one.
    fn load(&self) -> Result<Option<Identity>, String>;
    /// Keeps a new identity (replacing any).
    fn save(&self, id: &Identity) -> Result<(), String>;
    /// Throws it away (disconnect, removed, other server).
    fn forget(&self) -> Result<(), String>;
}

fn key32(s: &str) -> Result<[u8; 32], String> {
    STANDARD
        .decode(s.trim())
        .map_err(|e| e.to_string())?
        .try_into()
        .map_err(|_| "not 32 bytes".to_string())
}

fn write_private(path: &Path, text: &str) -> Result<(), String> {
    use std::io::Write;
    use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
    let mut f = std::fs::OpenOptions::new()
        .create(true)
        .write(true)
        .truncate(true)
        .mode(0o600)
        .open(path)
        .map_err(|e| e.to_string())?;
    f.write_all(text.as_bytes()).map_err(|e| e.to_string())?;
    std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600))
        .map_err(|e| e.to_string())
}

/// Keys in files in the pairing folder (tests and development): `device.json` (id and public
/// keys), `sign.key`, `agree.key` (base64), all 600.
pub struct KeyFiles {
    dir: PathBuf,
}

impl KeyFiles {
    /// In `dir`.
    pub fn new(dir: &Path) -> KeyFiles {
        KeyFiles {
            dir: dir.to_path_buf(),
        }
    }
}

impl Keys for KeyFiles {
    fn load(&self) -> Result<Option<Identity>, String> {
        let (d, s, a) = (
            self.dir.join("device.json"),
            self.dir.join("sign.key"),
            self.dir.join("agree.key"),
        );
        if !(d.exists() && s.exists() && a.exists()) {
            return Ok(None);
        }
        let dev: serde_json::Value =
            serde_json::from_str(&std::fs::read_to_string(&d).map_err(|e| e.to_string())?)
                .map_err(|e| e.to_string())?;
        let id = dev["deviceId"]
            .as_str()
            .ok_or("device.json: no deviceId")?
            .to_string();
        let sign = key32(&std::fs::read_to_string(&s).map_err(|e| e.to_string())?)?;
        let agree = key32(&std::fs::read_to_string(&a).map_err(|e| e.to_string())?)?;
        Ok(Some(Identity::from_keys(id, sign, agree)))
    }

    fn save(&self, id: &Identity) -> Result<(), String> {
        write_private(&self.dir.join("sign.key"), &STANDARD.encode(id.sign_priv))?;
        write_private(&self.dir.join("agree.key"), &STANDARD.encode(id.agree_priv))?;
        let dev = serde_json::json!({ "deviceId": id.id, "signPub": id.sign_pub, "agreePub": id.agree_pub });
        write_private(
            &self.dir.join("device.json"),
            &serde_json::to_string_pretty(&dev).expect("json"),
        )
    }

    fn forget(&self) -> Result<(), String> {
        for f in ["sign.key", "agree.key", "device.json"] {
            match std::fs::remove_file(self.dir.join(f)) {
                Err(e) if e.kind() != std::io::ErrorKind::NotFound => return Err(e.to_string()),
                _ => {}
            }
        }
        Ok(())
    }
}

/// Keys in the macOS keychain: one generic password item holding the id and both private keys. Only
/// this user can read it; it stays on this computer.
#[cfg(target_os = "macos")]
pub struct Keychain {
    service: String,
    account: String,
}

#[cfg(target_os = "macos")]
impl Keychain {
    /// The item `service` / `account` (the app uses `CouchShip` / `device-identity`).
    pub fn new(service: &str, account: &str) -> Keychain {
        Keychain {
            service: service.into(),
            account: account.into(),
        }
    }
}

#[cfg(target_os = "macos")]
impl Keys for Keychain {
    fn load(&self) -> Result<Option<Identity>, String> {
        use security_framework::passwords::get_generic_password;
        let bytes = match get_generic_password(&self.service, &self.account) {
            Ok(b) => b,
            Err(e) if e.code() == -25300 => return Ok(None), // errSecItemNotFound
            Err(e) => return Err(e.to_string()),
        };
        let v: serde_json::Value = serde_json::from_slice(&bytes).map_err(|e| e.to_string())?;
        let id = v["id"].as_str().ok_or("keychain: no id")?.to_string();
        Ok(Some(Identity::from_keys(
            id,
            key32(v["sign"].as_str().ok_or("keychain: no sign")?)?,
            key32(v["agree"].as_str().ok_or("keychain: no agree")?)?,
        )))
    }

    fn save(&self, id: &Identity) -> Result<(), String> {
        use security_framework::passwords::set_generic_password;
        let v = serde_json::json!({ "id": id.id, "sign": STANDARD.encode(id.sign_priv), "agree": STANDARD.encode(id.agree_priv) });
        set_generic_password(&self.service, &self.account, v.to_string().as_bytes())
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

/// The record file and the keys.
pub struct Store {
    dir: PathBuf,
    keys: Box<dyn Keys>,
}

impl Store {
    /// The pairing folder (made 700) and where the keys are.
    pub fn open(dir: &Path, keys: Box<dyn Keys>) -> Result<Store, String> {
        use std::os::unix::fs::PermissionsExt;
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
        std::fs::set_permissions(dir, std::fs::Permissions::from_mode(0o700))
            .map_err(|e| e.to_string())?;
        Ok(Store {
            dir: dir.to_path_buf(),
            keys,
        })
    }

    /// The record; empty when there is none.
    pub fn read(&self) -> Record {
        std::fs::read_to_string(self.dir.join("pairing.json"))
            .ok()
            .and_then(|s| serde_json::from_str(&s).ok())
            .unwrap_or_default()
    }

    /// Changes the record.
    pub fn update(&self, f: impl FnOnce(&mut Record)) -> Result<Record, String> {
        let mut r = self.read();
        f(&mut r);
        write_private(
            &self.dir.join("pairing.json"),
            &serde_json::to_string_pretty(&r).expect("json"),
        )?;
        Ok(r)
    }

    /// The identity, if there is one.
    pub fn identity(&self) -> Option<Identity> {
        self.keys.load().ok().flatten()
    }

    /// Makes and keeps a new identity.
    pub fn create_identity(&self) -> Result<Identity, String> {
        let id = Identity::generate()?;
        self.keys.save(&id)?;
        Ok(id)
    }

    /// Throws away the identity and what belonged to the account.
    pub fn forget_identity(&self) -> Result<(), String> {
        self.keys.forget()?;
        self.update(|r| {
            r.linked = Some(false);
            r.account_email = None;
            r.notice_cursor = None;
            r.pc_nonces = None;
            r.phones = None;
            r.joined = None;
        })
        .map(|_| ())
    }
}
