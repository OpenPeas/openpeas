//! A picture Claude drew for the person with the desktop app's drawing tool is a line of the task's
//! conversation, where it was drawn and before the question that follows it; one too big or one an
//! older plugin sent nothing for is said as such; a question raised in the same round says a
//! picture comes with it. Made-up conversations only.

use pocketpane_core::engine::*;
use pocketpane_crypto::{Me, Peer};
use pocketpane_protocol::bridge::*;
use pocketpane_protocol::sync::{CardKind, MAX_DRAWING, Message, Who};
use serde_json::{Value, json};

const PC: &str = "d_pc_7c1e";
const PHONE: &str = "d_phone_4b20";
const T0: u64 = 1_794_298_920_000;
const DRAW: &str = "mcp__visualize__show_widget";
const SVG: &str = "<svg width=\"100%\" viewBox=\"0 0 680 120\" role=\"img\"><title>Two layouts</title>\
<g class=\"c-blue\"><rect x=\"40\" y=\"40\" width=\"200\" height=\"44\" rx=\"8\"/>\
<text class=\"th\" x=\"140\" y=\"62\" text-anchor=\"middle\">A</text></g></svg>";

fn fresh() -> Engine {
    let pc = Me {
        id: PC.into(),
        agree_priv: [7; 32],
    };
    let phone = Me {
        id: PHONE.into(),
        agree_priv: [9; 32],
    };
    Engine::new(
        pc,
        vec![Peer {
            id: PHONE.into(),
            agree_pub: phone.agree_pub(),
        }],
        "ep1",
        T0,
    )
}

fn hello(e: &mut Engine, window: &str) -> String {
    e.hello(
        Hello {
            window: window.into(),
            instance: "i1".into(),
            bridge: BRIDGE,
            plugin_version: "1.0.27".into(),
            claude_version: None,
            surface: Some("desktop".into()),
            cwd: "/tmp/cs-1207-draw/couchship".into(),
            model: None,
            permission_mode: None,
            started_by: None,
            session_started_ms: None,
        },
        Some("feature".into()),
        T0,
    );
    e.ledger().window(window).unwrap().task_id.clone()
}

fn ev(e: &mut Engine, window: &str, seq: u64, at: u64, kind: EventKind) {
    e.events(
        Events {
            window: window.into(),
            instance: "i1".into(),
            events: vec![Event { seq, at, kind }],
        },
        at,
    )
    .unwrap();
}

fn turn_start(id: &str) -> EventKind {
    EventKind::TurnStart {
        turn_id: Some(id.into()),
        agent: None,
    }
}

fn said(turn: &str, step: u32, text: &str) -> EventKind {
    EventKind::Text {
        turn_id: Some(turn.into()),
        step: Some(step),
        mid: Some(true),
        text: text.into(),
    }
}

fn tool_start(tool: &str, call: &str, agent: Option<&str>) -> EventKind {
    EventKind::ToolStart {
        tool: tool.into(),
        call_id: Some(call.into()),
        agent: agent.map(String::from),
        command: None,
        file: None,
        what: None,
        brief: None,
    }
}

fn tool_done(tool: &str, call: &str, is_error: bool, drawing: Option<Drawing>) -> EventKind {
    EventKind::ToolDone {
        tool: tool.into(),
        call_id: Some(call.into()),
        is_error,
        background_task: None,
        output_file: None,
        drawing,
    }
}

fn picture(title: &str, code: &str) -> Option<Drawing> {
    Some(Drawing {
        title: Some(title.into()),
        code: Some(code.into()),
        too_big: false,
    })
}

/// The whole of a drawing call, as a plugin of now reports it.
fn draw(e: &mut Engine, seq: u64, at: u64, call: &str, d: Option<Drawing>) {
    ev(e, "w1", seq, at, tool_start(DRAW, call, None));
    ev(e, "w1", seq + 1, at + 50, tool_done(DRAW, call, false, d));
}

fn messages(e: &Engine, task: &str) -> Vec<Message> {
    e.task_detail(task).messages.unwrap_or_default()
}

/// The drawing lines: `(outcome, short name, code)`.
fn drawings(e: &Engine, task: &str) -> Vec<(String, String, Option<String>)> {
    messages(e, task)
        .into_iter()
        .filter_map(|m| {
            let n = m.note?;
            (n.kind == "drawing").then_some((n.outcome, m.text, n.code))
        })
        .collect()
}

fn question(card: &str, agent: Option<&str>) -> CardRequest {
    CardRequest {
        window: "w1".into(),
        instance: "i1".into(),
        card_id: card.into(),
        tool: "AskUserQuestion".into(),
        input: json!({"questions": [{"question": "How should the dot and the status text sit?", "header": "Layout",
            "options": [{"label": "A dot before the text"}, {"label": "B text beside the dot, top right"}], "multiSelect": false}]}),
        suggestions: None,
        permission_mode: Some("default".into()),
        agent: agent.map(String::from),
        must_ask: false,
    }
}

#[test]
fn a_picture_claude_drew_is_a_line_of_the_conversation_where_it_was_drawn() {
    let mut e = fresh();
    let task = hello(&mut e, "w1");
    ev(&mut e, "w1", 1, T0 + 1_000, turn_start("u1"));
    ev(
        &mut e,
        "w1",
        2,
        T0 + 2_000,
        said("u1", 0, "Here are the two layouts."),
    );
    draw(&mut e, 3, T0 + 2_100, "d1", picture("dot_layouts", SVG));
    ev(
        &mut e,
        "w1",
        5,
        T0 + 3_000,
        said("u1", 1, "Now how the time and the amount line up."),
    );
    draw(
        &mut e,
        6,
        T0 + 3_100,
        "d2",
        picture("time_and_cost", "<div>right aligned</div>"),
    );

    let ms = messages(&e, &task);
    let shape: Vec<(Who, Option<&str>)> = ms
        .iter()
        .map(|m| (m.who, m.note.as_ref().map(|n| n.kind.as_str())))
        .collect();
    // Each picture right after the words that announce it, in the order they were drawn.
    assert_eq!(
        shape,
        vec![
            (Who::Claude, None),
            (Who::Note, Some("drawing")),
            (Who::Claude, None),
            (Who::Note, Some("drawing")),
        ]
    );
    // On the wire: a note line a phone that does not know the kind leaves out.
    assert_eq!(
        serde_json::to_value(&ms[1]).unwrap(),
        json!({"who": "note", "kind": "drawing", "outcome": "ok", "text": "dot_layouts",
               "code": SVG, "at": ms[1].at})
    );
    assert_eq!(
        drawings(&e, &task),
        vec![
            ("ok".into(), "dot_layouts".into(), Some(SVG.into())),
            (
                "ok".into(),
                "time_and_cost".into(),
                Some("<div>right aligned</div>".into())
            ),
        ]
    );
    // The other lines are written as before: nothing new on them for an older phone to trip on.
    assert!(serde_json::to_value(&ms[0]).unwrap().get("code").is_none());
}

#[test]
fn the_question_that_follows_says_a_picture_comes_with_it() {
    let mut e = fresh();
    let task = hello(&mut e, "w1");
    ev(&mut e, "w1", 1, T0 + 1_000, turn_start("u1"));
    draw(&mut e, 2, T0 + 2_000, "d1", picture("dot_layouts", SVG));
    assert_eq!(e.card(question("q1", None), T0 + 3_000), Ok(CardRoute::Ask));
    let c = e.ledger().cards()[0].card.clone();
    assert_eq!((c.kind, c.drawing), (CardKind::Question, Some(true)));
    assert_eq!(
        serde_json::to_value(&c).unwrap()["drawing"],
        Value::Bool(true)
    );
    // The picture is in the conversation before the card was raised (the page puts cards last).
    let drawn_at = messages(&e, &task)
        .into_iter()
        .find(|m| m.note.as_ref().is_some_and(|n| n.kind == "drawing"))
        .unwrap()
        .at;
    assert!(drawn_at < c.since, "{drawn_at} < {}", c.since);
}

#[test]
fn a_question_with_no_picture_in_its_round_says_nothing_of_one() {
    let mut e = fresh();
    hello(&mut e, "w1");
    // A picture in an earlier round, ended.
    ev(&mut e, "w1", 1, T0 + 1_000, turn_start("u1"));
    draw(&mut e, 2, T0 + 2_000, "d1", picture("old_one", SVG));
    ev(
        &mut e,
        "w1",
        4,
        T0 + 3_000,
        EventKind::TurnComplete {
            turn_id: Some("u1".into()),
            agent: None,
            aborted: false,
            reason: None,
            ms: Some(2_000),
        },
    );
    ev(&mut e, "w1", 5, T0 + 60_000, turn_start("u2"));
    assert_eq!(
        e.card(question("q2", None), T0 + 61_000),
        Ok(CardRoute::Ask)
    );
    let c = e.ledger().cards()[0].card.clone();
    assert_eq!(c.drawing, None);
    // Not written at all: the card is as it was for an older phone.
    assert!(serde_json::to_value(&c).unwrap().get("drawing").is_none());
}

#[test]
fn what_the_person_said_since_ends_the_round_too() {
    let mut e = fresh();
    hello(&mut e, "w1");
    ev(&mut e, "w1", 1, T0 + 1_000, turn_start("u1"));
    draw(&mut e, 2, T0 + 2_000, "d1", picture("old_one", SVG));
    // Typed on the computer in the middle of the turn: what is asked next answers that.
    ev(
        &mut e,
        "w1",
        4,
        T0 + 3_000,
        EventKind::Prompt {
            origin: "pc".into(),
            text: "Never mind the picture, ask me about the release".into(),
            attachments: None,
            images: None,
        },
    );
    assert_eq!(e.card(question("q3", None), T0 + 4_000), Ok(CardRoute::Ask));
    assert_eq!(e.ledger().cards()[0].card.drawing, None);
}

#[test]
fn the_question_a_window_leaves_as_its_turn_ends_says_so_too() {
    let mut e = fresh();
    hello(&mut e, "w1");
    ev(&mut e, "w1", 1, T0 + 1_000, turn_start("u1"));
    draw(&mut e, 2, T0 + 2_000, "d1", picture("dot_layouts", SVG));
    ev(
        &mut e,
        "w1",
        4,
        T0 + 3_000,
        EventKind::Ask {
            question: "Which layout?".into(),
            options: vec!["A".into(), "B".into()],
            buttons: vec![],
            recap: None,
        },
    );
    ev(
        &mut e,
        "w1",
        5,
        T0 + 3_500,
        EventKind::TurnComplete {
            turn_id: Some("u1".into()),
            agent: None,
            aborted: false,
            reason: None,
            ms: Some(2_500),
        },
    );
    let cards = e.ledger().cards();
    let c = &cards
        .iter()
        .find(|c| c.card.closing == Some(true))
        .unwrap()
        .card;
    assert_eq!(c.drawing, Some(true));
}

#[test]
fn a_picture_too_big_is_only_said_to_be_one() {
    let mut e = fresh();
    let task = hello(&mut e, "w1");
    ev(&mut e, "w1", 1, T0 + 1_000, turn_start("u1"));
    // As the plugin sends one over its limit: the mark, no code.
    let marked = Some(Drawing {
        title: Some("big_chart".into()),
        code: None,
        too_big: true,
    });
    draw(&mut e, 2, T0 + 2_000, "d1", marked);
    // A plugin that let one through whole: the core keeps to the same limit.
    let big = format!("<div>{}</div>", "a".repeat(MAX_DRAWING + 1));
    assert!(big.len() > MAX_DRAWING);
    draw(&mut e, 4, T0 + 3_000, "d2", picture("big_again", &big));
    // Exactly at the limit: kept whole.
    let edge = "a".repeat(MAX_DRAWING);
    draw(&mut e, 6, T0 + 4_000, "d3", picture("just_fits", &edge));
    assert_eq!(
        drawings(&e, &task),
        vec![
            ("too_big".into(), "big_chart".into(), None),
            ("too_big".into(), "big_again".into(), None),
            ("ok".into(), "just_fits".into(), Some(edge)),
        ]
    );
    // Still a picture in the round: the question says so, and the page says where to look.
    assert_eq!(e.card(question("q1", None), T0 + 5_000), Ok(CardRoute::Ask));
    assert_eq!(e.ledger().cards()[0].card.drawing, Some(true));
}

#[test]
fn an_older_plugin_that_sends_no_picture_still_leaves_a_line() {
    let mut e = fresh();
    let task = hello(&mut e, "w1");
    // Events as a plugin from before the pictures writes them: `tool_done` has no `drawing`.
    let old: Events = serde_json::from_value(json!({
        "window": "w1", "instance": "i1",
        "events": [
            {"seq": 1, "at": T0 + 1_000, "kind": "turn_start", "turn_id": "u1"},
            {"seq": 2, "at": T0 + 2_000, "kind": "tool_start", "tool": DRAW, "call_id": "d1"},
            {"seq": 3, "at": T0 + 2_050, "kind": "tool_done", "tool": DRAW, "call_id": "d1", "is_error": false},
        ]
    }))
    .unwrap();
    e.events(old, T0 + 2_050).unwrap();
    assert_eq!(
        drawings(&e, &task),
        vec![("missing".into(), String::new(), None)]
    );
    let m = messages(&e, &task).pop().unwrap();
    assert_eq!(
        serde_json::to_value(&m).unwrap(),
        json!({"who": "note", "kind": "drawing", "outcome": "missing", "text": "", "at": m.at})
    );
}

#[test]
fn a_call_that_failed_and_a_helpers_own_draw_nothing() {
    let mut e = fresh();
    let task = hello(&mut e, "w1");
    ev(&mut e, "w1", 1, T0 + 1_000, turn_start("u1"));
    // Refused or failed: nothing was shown on the computer.
    ev(&mut e, "w1", 2, T0 + 2_000, tool_start(DRAW, "d1", None));
    ev(
        &mut e,
        "w1",
        3,
        T0 + 2_050,
        tool_done(DRAW, "d1", true, None),
    );
    // A helper's own call: the desktop app shows only the main conversation's.
    ev(
        &mut e,
        "w1",
        4,
        T0 + 3_000,
        tool_start(DRAW, "d2", Some("a1")),
    );
    ev(
        &mut e,
        "w1",
        5,
        T0 + 3_050,
        tool_done(DRAW, "d2", false, None),
    );
    // Another tool that happens to end with the same field left empty.
    ev(&mut e, "w1", 6, T0 + 4_000, tool_start("Read", "r1", None));
    ev(
        &mut e,
        "w1",
        7,
        T0 + 4_050,
        tool_done("Read", "r1", false, None),
    );
    assert_eq!(drawings(&e, &task), vec![]);
    assert_eq!(e.card(question("q1", None), T0 + 5_000), Ok(CardRoute::Ask));
    assert_eq!(e.ledger().cards()[0].card.drawing, None);
}

#[test]
fn a_detail_with_pictures_still_fits_one_message_and_the_newest_stays_whole() {
    let mut e = fresh();
    let task = hello(&mut e, "w1");
    ev(&mut e, "w1", 1, T0 + 1_000, turn_start("u1"));
    // Four pictures at the limit: more than one relay message holds.
    let mut seq = 2;
    for i in 0..4u64 {
        let code = format!("<div data-n=\"{i}\">{}</div>", "x".repeat(MAX_DRAWING - 40));
        draw(
            &mut e,
            seq,
            T0 + 2_000 + i * 1_000,
            &format!("d{i}"),
            picture(&format!("chart_{i}"), &code),
        );
        seq += 2;
    }
    let mut d = e.task_detail(&task);
    let cut = fit_detail(&mut d, DETAIL_BUDGET);
    assert!(cut.is_some());
    assert!(serde_json::to_string(&d).unwrap().len() <= DETAIL_BUDGET);
    let left = d.messages.clone().unwrap();
    // The oldest went, counted as earlier ones (the phone fetches them going up); the newest is whole.
    assert_eq!(left.len() + d.earlier.unwrap_or(0) as usize, 4);
    let newest = left.last().unwrap();
    assert_eq!(newest.text, "chart_3");
    let code = newest.note.as_ref().unwrap().code.as_ref().unwrap();
    assert!(code.starts_with("<div data-n=\"3\">") && code.ends_with("</div>"));
    // And what went is there to fetch, each picture whole.
    let page = e.detail_before(&task, &left[0].at);
    let older = page["messages"].as_array().unwrap();
    assert!(!older.is_empty());
    for m in older {
        assert_eq!(m["kind"], "drawing");
        assert!(m["code"].as_str().unwrap().ends_with("</div>"));
    }
}

#[test]
fn a_drawing_survives_a_restart() {
    let mut e = fresh();
    let task = hello(&mut e, "w1");
    ev(&mut e, "w1", 1, T0 + 1_000, turn_start("u1"));
    draw(&mut e, 2, T0 + 2_000, "d1", picture("dot_layouts", SVG));
    // The state and, kept in rows of their own, each task's detail.
    let (saved, detail) = (e.save(), e.detail_json(&task).unwrap());
    let pc = Me {
        id: PC.into(),
        agree_priv: [7; 32],
    };
    let phone = Me {
        id: PHONE.into(),
        agree_priv: [9; 32],
    };
    let mut again = Engine::load(
        pc,
        vec![Peer {
            id: PHONE.into(),
            agree_pub: phone.agree_pub(),
        }],
        &saved,
    )
    .unwrap();
    again.put_details(vec![(task.clone(), detail)]);
    assert_eq!(
        drawings(&again, &task),
        vec![("ok".into(), "dot_layouts".into(), Some(SVG.into()))]
    );
}
