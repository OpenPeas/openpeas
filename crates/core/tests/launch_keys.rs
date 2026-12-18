//! Privacy policy: the core's private keys stay in the key place only (the keychain, or with `keys
//! = "files"` the pairing folder), readable by this user only, and nothing else the core writes
//! carries them.

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD;
use pocketpane_core::pairing::store::{KeyFiles, Store};
use std::os::unix::fs::PermissionsExt;
use std::path::PathBuf;

struct Tmp(PathBuf);
impl Tmp {
    fn new(tag: &str) -> Tmp {
        let mut b = [0u8; 6];
        getrandom::fill(&mut b).unwrap();
        let hex: String = b.iter().map(|x| format!("{x:02x}")).collect();
        let p = std::env::temp_dir().join(format!("cs-lkeys-{tag}-{hex}"));
        std::fs::create_dir_all(&p).unwrap();
        Tmp(p)
    }
}
impl Drop for Tmp {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn mode(p: &std::path::Path) -> u32 {
    std::fs::metadata(p).unwrap().permissions().mode() & 0o777
}

#[test]
fn lk1_key_files_are_private_and_only_where_they_belong() {
    let t = Tmp::new("files");
    let dir = t.0.join("pairing");
    let store = Store::open(&dir, Box::new(KeyFiles::new(&dir))).unwrap();
    assert_eq!(mode(&dir), 0o700, "the pairing folder is this user's only");
    let id = store.create_identity().unwrap();
    for f in ["sign.key", "agree.key", "device.json"] {
        assert_eq!(mode(&dir.join(f)), 0o600, "{f}");
    }
    store
        .update(|r| r.account_email = Some("a@example.com".into()))
        .unwrap();
    assert_eq!(mode(&dir.join("pairing.json")), 0o600);

    let secrets = [
        STANDARD.encode(id.sign_priv),
        STANDARD.encode(id.agree_priv),
    ];
    for e in std::fs::read_dir(&dir).unwrap() {
        let p = e.unwrap().path();
        let name = p.file_name().unwrap().to_string_lossy().into_owned();
        let text = std::fs::read_to_string(&p).unwrap_or_default();
        let holds: Vec<bool> = secrets.iter().map(|s| text.contains(s.as_str())).collect();
        match name.as_str() {
            "sign.key" => assert_eq!(holds, vec![true, false]),
            "agree.key" => assert_eq!(holds, vec![false, true]),
            _ => assert_eq!(holds, vec![false, false], "{name} carries a private key"),
        }
    }
    // Nothing is written outside the folder it was given.
    let outside: Vec<_> = std::fs::read_dir(&t.0)
        .unwrap()
        .map(|e| e.unwrap().file_name())
        .collect();
    assert_eq!(outside, vec![std::ffi::OsString::from("pairing")]);
}

#[test]
fn lk2_the_identity_comes_back_and_forgetting_removes_the_keys() {
    let t = Tmp::new("forget");
    let store = Store::open(&t.0, Box::new(KeyFiles::new(&t.0))).unwrap();
    assert!(store.identity().is_none());
    let id = store.create_identity().unwrap();
    let again = Store::open(&t.0, Box::new(KeyFiles::new(&t.0)))
        .unwrap()
        .identity()
        .unwrap();
    assert_eq!(
        (again.id.clone(), again.sign_priv, again.agree_priv),
        (id.id.clone(), id.sign_priv, id.agree_priv)
    );
    store.forget_identity().unwrap();
    for f in ["sign.key", "agree.key", "device.json"] {
        assert!(!t.0.join(f).exists(), "{f} left behind");
    }
    assert!(store.identity().is_none());
    assert_eq!(store.read().linked, Some(false));
}
