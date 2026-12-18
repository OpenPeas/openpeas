//! The edges of receiving a phone's file that `inbox.rs` does not pin down.

use pocketpane_core::inbox::{self, Incoming, MAX_FILE, PART_SIZE};

fn incoming(size: u64) -> Incoming {
    Incoming {
        blob_id: "b_0123456789abcdef01234567".into(),
        name: "a.bin".into(),
        size,
        parts: size.div_ceil(PART_SIZE).max(1) as u32,
        sha256: "a".repeat(64),
        key: [7; 32],
    }
}

#[test]
fn exactly_100_mb_is_allowed_one_byte_more_is_too_large() {
    assert_eq!(MAX_FILE, 100 * 1024 * 1024, "the limit the phone says too");
    assert!(inbox::check(&incoming(MAX_FILE)).is_ok());
    assert_eq!(
        inbox::check(&incoming(MAX_FILE + 1)).unwrap_err().0,
        "too_large"
    );
    assert!(
        inbox::check(&incoming(0)).is_ok(),
        "an empty file is one part"
    );
    assert!(inbox::check(&incoming(1)).is_ok());
}

#[test]
fn the_part_count_must_fit_the_size_exactly() {
    for size in [1, PART_SIZE - 1, PART_SIZE, PART_SIZE + 1, 3 * PART_SIZE] {
        let mut f = incoming(size);
        assert!(inbox::check(&f).is_ok(), "{size}");
        f.parts += 1;
        assert_eq!(
            inbox::check(&f).unwrap_err().0,
            "failed",
            "one part too many for {size}"
        );
        f.parts -= 2;
        if f.parts > 0 || size > 0 {
            assert_eq!(
                inbox::check(&f).unwrap_err().0,
                "failed",
                "one part short for {size}"
            );
        }
    }
}

#[test]
fn a_bad_blob_id_or_hash_is_refused() {
    for id in [
        "b_0123456789abcdef0123456",   // 23 hex
        "b_0123456789abcdef012345678", // 25 hex
        "b_0123456789ABCDEF01234567",  // upper case
        "x_0123456789abcdef01234567",
        "b_../../../../etc/passwd000",
        "",
    ] {
        let mut f = incoming(10);
        f.blob_id = id.into();
        assert_eq!(inbox::check(&f).unwrap_err().0, "failed", "{id:?}");
    }
    for h in [
        "a".repeat(63),
        "a".repeat(65),
        "g".repeat(64),
        String::new(),
    ] {
        let mut f = incoming(10);
        f.sha256 = h.clone();
        assert_eq!(inbox::check(&f).unwrap_err().0, "failed", "{h:?}");
    }
}

#[test]
fn names_stay_one_plain_file() {
    assert_eq!(inbox::safe_name(".."), "file");
    assert_eq!(inbox::safe_name("."), "file");
    assert_eq!(inbox::safe_name(""), "file");
    assert_eq!(inbox::safe_name("   "), "file");
    assert_eq!(inbox::safe_name("../../etc/passwd"), "passwd");
    assert_eq!(inbox::safe_name("..\\..\\win.ini"), "win.ini");
    assert_eq!(inbox::safe_name(".env"), "env", "not hidden");
    assert_eq!(inbox::safe_name("a\u{0}b\nc.txt"), "a_b_c.txt");
    assert_eq!(inbox::safe_name("a:b*c?.txt"), "a_b_c_.txt");
    let long = format!("{}.jpeg", "é".repeat(100));
    let s = inbox::safe_name(&long);
    assert!(s.len() <= 120 && s.ends_with(".jpeg"), "{s}");
}

/// "the prompt the window gets asks it to only look, not change, not delete".
#[test]
fn the_window_is_told_to_only_look_not_change_or_delete() {
    let s = inbox::tell_window(".phone-inbox/a.png", "image/png", 2048).to_lowercase();
    assert!(s.contains(".phone-inbox/a.png"));
    let no_change = [
        "do not modify",
        "don't modify",
        "do not change",
        "don't change",
        "do not edit",
        "don't edit",
    ];
    let no_delete = [
        "do not delete",
        "don't delete",
        "do not remove",
        "don't remove",
    ];
    assert!(
        no_change.iter().any(|p| s.contains(p)),
        "no 'don't change it' in: {s}"
    );
    assert!(
        no_delete.iter().any(|p| s.contains(p)),
        "no 'don't delete it' in: {s}"
    );
}

#[test]
fn the_size_reads_in_kb_or_mb() {
    assert!(inbox::tell_window("p", "m", 1).contains("1 KB"));
    assert!(inbox::tell_window("p", "m", 1024 * 1024).contains("1.0 MB"));
}
