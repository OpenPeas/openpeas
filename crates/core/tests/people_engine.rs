//! The engine's two doors for contacts (package C2): a phone's `people.keys.*` over the sync
//! channel, and the contacts runtime's answer back to the phone. In this test process the runtime
//! does not run, so the engine answers as an old computer does (`unsupported`, never silence).

use pocketpane_core::engine::*;
use pocketpane_crypto::{Head, Me, Peer, open_json, parse_envelope, seal};
use pocketpane_protocol::sync::{PeopleKeysShare, Secret, ToPhone};
use serde_json::{Value, json};

const PC: &str = "d_pc_7c1e";
const PHONE: &str = "d_phone_4b20";
const T0: u64 = 1_794_298_920_000;

struct World {
    core: Engine,
    phone: Me,
    pc_pub: [u8; 32],
}

fn world() -> World {
    let pc = Me {
        id: PC.into(),
        agree_priv: [7; 32],
    };
    let phone = Me {
        id: PHONE.into(),
        agree_priv: [9; 32],
    };
    let pc_pub = pc.agree_pub();
    let core = Engine::new(
        pc,
        vec![Peer {
            id: PHONE.into(),
            agree_pub: phone.agree_pub(),
        }],
        "ep1",
        T0,
    );
    World {
        core,
        phone,
        pc_pub,
    }
}

impl World {
    fn send(&mut self, body: Value, now: u64) -> String {
        let id = pocketpane_crypto::new_msg_id().unwrap();
        let env = seal(
            &self.phone,
            &Peer {
                id: PC.into(),
                agree_pub: self.pc_pub,
            },
            Head {
                msg_id: id.clone(),
                sent_at: now,
                expires_at: now + 60_000,
            },
            body.to_string().as_bytes(),
        )
        .unwrap();
        self.core
            .receive(&serde_json::to_string(&env).unwrap(), now);
        id
    }
    fn got(&mut self) -> Vec<Value> {
        let pc = Peer {
            id: PC.into(),
            agree_pub: self.pc_pub,
        };
        self.core
            .take_out()
            .into_iter()
            .map(|p| open_json(&self.phone, &pc, &parse_envelope(&p.payload).unwrap()).unwrap())
            .collect()
    }
}

#[test]
fn keys_from_a_phone_without_the_runtime_are_answered_unsupported() {
    let mut w = world();
    let k = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=";
    for (t, body) in [
        (
            "people.keys.request",
            json!({ "type": "people.keys.request", "schema": 1, "box_pub": k, "sign_pub": k }),
        ),
        (
            "people.keys.share",
            json!({ "type": "people.keys.share", "schema": 1, "account_sign_priv": k, "profile_key": k,
                    "claim_key": k, "device_list_version": 3 }),
        ),
    ] {
        let id = w.send(body, T0);
        let got = w.got();
        let r = got
            .iter()
            .find(|v| v["type"] == format!("{t}.result"))
            .expect("answered");
        assert_eq!(r["outcome"], "unsupported");
        assert_eq!(r["req_msg_id"], id.as_str());
        // Never the keys back in an answer or a log line.
        assert!(
            !got.iter()
                .any(|v| v.to_string().contains("account_sign_priv"))
        );
    }
}

#[test]
fn the_runtime_answers_the_phone_through_the_engine() {
    let mut w = world();
    w.core.send_people(
        PHONE,
        ToPhone::PeopleKeysRequest {
            box_pub: "Ym94".into(),
            sign_pub: "c2lnbg==".into(),
        },
        T0,
    );
    w.core.send_people(
        PHONE,
        ToPhone::PeopleKeysShare(PeopleKeysShare {
            account_sign_priv: Secret("cHJpdg==".into()),
            profile_key: Secret("cHJvZg==".into()),
            claim_key: Secret("Y2xhaW0=".into()),
            device_list_version: 4,
            profile_version: Some(2),
        }),
        T0,
    );
    let got = w.got();
    let req = got
        .iter()
        .find(|v| v["type"] == "people.keys.request")
        .unwrap();
    assert_eq!(req["box_pub"], "Ym94");
    assert_eq!(req["device_id"], PC);
    let share = got
        .iter()
        .find(|v| v["type"] == "people.keys.share")
        .unwrap();
    assert_eq!(share["account_sign_priv"], "cHJpdg==");
    assert_eq!(share["device_list_version"], 4);
}

/// `clone.set` on a computer without contacts: answered as an old one does (protocol-people 10.1).
#[test]
fn my_answer_for_the_clone_without_the_runtime_is_unsupported() {
    let mut w = world();
    let id = w.send(
        json!({ "type": "clone.set", "schema": 1, "answer": { "question_id": "cq_1", "text": "yes" } }),
        T0,
    );
    let got = w.got();
    let r = got
        .iter()
        .find(|v| v["type"] == "clone.set.result")
        .expect("answered");
    assert_eq!(r["outcome"], "unsupported");
    assert_eq!(r["req_msg_id"], id.as_str());
}

fn said(key: &str, what: &str) -> pocketpane_core::clone::words::Line {
    use pocketpane_core::clone::words::{Lang, line};
    line(Lang::En, key, &[("name", "Li Qin"), ("what", what)])
}

/// What my clone did goes in the activity log as its own kind, with whom (protocol-sync 4.7), and a
/// hash of whose conversation it was: my phone opens it (CC-101). Someone who asked to be forgotten: every line about them
/// goes, one without name or words is left.
#[test]
fn the_clones_lines_in_the_log() {
    let mut w = world();
    w.core.log_clone(
        &said("Answered {name} for you: {what}", "I have pneumonia"),
        "Li Qin",
        "vr_1",
        T0,
    );
    w.core.log_clone(
        &said("Declined {name}: {what}", "agree to lend money for you"),
        "Li Qin",
        "vr_1",
        T0 + 1,
    );
    // Another of the same name.
    w.core.log_clone(
        &said("Answered {name} for you: {what}", "are you there"),
        "Li Qin",
        "vr_2",
        T0 + 2,
    );
    let l = w.core.log_items();
    assert_eq!(l.len(), 3);
    assert_eq!(l[1]["kind"], "clone");
    assert_eq!(l[1]["device"], "pc");
    assert_eq!(l[1]["text"], "Declined Li Qin: agree to lend money for you");
    assert_eq!(l[1]["about"], "Li Qin");
    assert_eq!(
        (&l[1]["who"], &l[0]["who"]),
        (&json!("vr_1"), &json!("vr_2"))
    );
    w.core.forget_clone_log(
        "vr_1",
        &said("They asked to be forgotten; deleted", ""),
        T0 + 3,
    );
    let l = w.core.log_items();
    assert_eq!(l.len(), 2);
    assert_eq!(l[0]["text"], "They asked to be forgotten; deleted");
    assert!(l[0].get("about").is_none() && l[0].get("who").is_none());
    assert_eq!(l[1]["text"], "Answered Li Qin for you: are you there");
    assert!(!w.core.save().contains("pneumonia"));
}

/// "What the clone did": as many of the clone's own lines as of all (the newest of everything left none of
/// them once much else was done), and in the language the Mac is in now, the other person's words as
/// they are.
#[test]
fn only_the_clones_lines_and_in_my_language_now() {
    use pocketpane_core::clone::words::{Lang, line};
    let mut w = world();
    w.core.log_clone(
        &said("Answered {name} for you: {what}", "are you there"),
        "Li Qin",
        "vr_1",
        T0,
    );
    let why = line(
        Lang::En,
        "Left {name}’s question to you ({why}): {what}",
        &[
            ("name", "Li Qin"),
            ("why", "needs a professional judgement"),
            ("what", "Can you sign it?"),
        ],
    );
    w.core.log_clone(&why, "Li Qin", "vr_1", T0 + 1);
    for i in 0..400 {
        w.core.log(
            "d_phone",
            "say",
            None,
            Some(format!("sentence {i}")),
            T0 + 2 + i,
        );
    }
    assert!(w.core.log_items().iter().all(|l| l["kind"] == "say"));
    let only = |l: Option<Lang>| w.core.log_items_of(Some("clone"), l);
    let kept = only(None);
    assert_eq!(kept.len(), 2);
    assert_eq!(kept[1]["text"], "Answered Li Qin for you: are you there");
    let zh = only(Some(Lang::Zh));
    let text = |i: usize| zh[i]["text"].as_str().unwrap().to_string();
    let for_you = "替你"; // zh-ok
    assert!(
        text(1).contains("Li Qin")
            && text(1).contains("are you there")
            && text(1).contains(for_you)
    );
    // The reason is ours and said in Chinese too; what they asked stays as they wrote it.
    assert!(
        text(0).contains("（要下专业判断）") && text(0).ends_with("Can you sign it?"), // zh-ok
        "{}",
        text(0)
    );
    let en = only(Some(Lang::En));
    assert!(
        en[0]["text"]
            .as_str()
            .unwrap()
            .contains("(needs a professional judgement)")
    );
    assert!(en.iter().all(|l| l.get("say").is_none()));
}
