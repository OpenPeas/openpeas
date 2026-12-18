// “Contacts” on the Mac: the people part of the state read, and the rules
// ported from the phone with its own examples (apps/mobile/src/people/model.test.ts): the order,
// the rail's number, the second line, search, the add checks, the notifications' rules.

import XCTest
@testable import CouchShip

final class PeopleTests: XCTestCase {
    private func person(_ id: String, _ extra: String = "") -> Person {
        // What is given comes first: the first of two same keys is the one read.
        let j = UIState.decode(Data(#"{"people":{"contacts":[{"id":"\#(id)"\#(extra),"tier":"receive","notify":"all","reach":"ok","unread":0,"rev":0}]}}"#.utf8))
        return PeopleState(j.people).contacts[0]
    }

    /// The core's sample (docs/protocol/samples/people/ui/state.people.json) reads whole.
    func testReadsTheCoresSample() throws {
        let url = LaunchRepo.root.appendingPathComponent("docs/protocol/samples/people/ui/state.people.json")
        let data = try Data(contentsOf: url)
        let j = try JSONDecoder().decode(JSON.self, from: data)
        let s = PeopleState(j)
        XCTAssertTrue(s.ready)
        XCTAssertNil(s.cover)
        XCTAssertEqual(s.contacts.count, 2)
        XCTAssertEqual(s.contacts[0].shown, "Ming (design)")
        XCTAssertEqual(s.contacts[0].unread, 3)
        XCTAssertEqual(s.contacts[0].last?.kind, "text")
        XCTAssertTrue(s.contacts[0].draft)
        XCTAssertEqual(s.contacts[1].shown, "li")
        XCTAssertTrue(s.contacts[1].muted)
        XCTAssertTrue(s.contacts[1].noHello)
        XCTAssertEqual(s.requests.first?.shown, "Zhao Liu")
        XCTAssertEqual(People.badge(s), 3)
    }

    /// How a task they sent is let through: read off the core's `take_mode`; none: never picked.
    func testTakeMode() {
        XCTAssertNil(person("a").takeMode)
        XCTAssertEqual(person("a", #","take_mode":"edits""#).takeMode, "edits")
        XCTAssertEqual(People.takeModeWord("auto"), L("p.ask.in.takeMode.auto"))
        XCTAssertEqual(People.takeModeWord("auto", pick: true), L("p.ask.in.takeMode.autoPick"))
        XCTAssertEqual(People.takeModeWord("edits"), L("p.ask.in.takeMode.edits"))
        XCTAssertEqual(People.takeModeNote("ask"), L("p.ask.in.takeMode.askSub"))
    }

    /// No phone, still coming, a new device waiting: the page says so in place of the list.
    func testWhatThePageShowsInsteadOfTheList() {
        XCTAssertEqual(PeopleState(.null).cover, "no_phone")
        for (st, want) in [("signed_out", "no_phone"), ("starting", "fetching"), ("need_keys", "fetching"),
                           ("joining", "joining"), ("old_server", "old"), ("ready", nil)] as [(String, String?)] {
            let s = PeopleState(UIState.decode(Data(#"{"people":{"status":"\#(st)"}}"#.utf8)).people)
            XCTAssertEqual(s.cover, want, st)
        }
    }

    /// Newest first; never moved, by when they became a contact (model.test.ts).
    func testOrder() {
        let a = person("a", #","since":100"#), b = person("b", #","since":1,"last":{"who":"them","kind":"text","at":300}"#),
            c = person("c", #","since":200"#)
        XCTAssertEqual(People.sorted([a, b, c]).map(\.id), ["b", "c", "a"])
    }

    /// The rail counts their sentences not looked at, muted people too; never below zero.
    func testTheRailsNumber() {
        var s = PeopleState(.null)
        s.contacts = [person("a", #","unread":2,"notify":"decisions""#), person("b"), person("c", #","unread":-3"#)]
        XCTAssertEqual(People.badge(s), 2)
    }

    /// The second line: a clone's words marked, pictures and files in words, someone who cannot be
    /// reached said so.
    func testTheSecondLine() {
        XCTAssertEqual(People.lastText(person("a", #","last":{"who":"my_clone","kind":"text","text":"好的\n明天给你"}"#)).text,  // zh-ok: Chinese UI text
                       L("p.contacts.byClone") + "好的 明天给你")  // zh-ok: Chinese UI text
        XCTAssertEqual(People.lastText(person("a", #","last":{"who":"them","kind":"image"}"#)).text, L("p.contacts.lastImage"))
        XCTAssertEqual(People.lastText(person("a", #","last":{"who":"them","kind":"file","file":"报价.pdf"}"#)).text,  // zh-ok: Chinese UI text
                       L("p.contacts.lastFile %@", "报价.pdf"))  // zh-ok: Chinese UI text
        let gone = People.lastText(person("a", #","reach":"unreachable""#))
        XCTAssertEqual(gone.text, L("p.contacts.cantReach"))
        XCTAssertTrue(gone.gone)
        XCTAssertEqual(People.lastText(person("a")).text, "")
        XCTAssertEqual(People.lastText(person("a", #","last":{"who":"me","kind":"retracted"}"#)).text, L("p.contactChat.youRetracted"))
    }

    /// Search: the note, the name, the email, any case.
    func testSearch() {
        let x = person("a", #","remark":"老李","name":"Li Ming","email":"li@example.com""#)  // zh-ok: Chinese UI text
        XCTAssertTrue(People.matches(x, "老李"))  // zh-ok: Chinese UI text
        XCTAssertTrue(People.matches(x, "ming"))
        XCTAssertTrue(People.matches(x, "EXAMPLE"))
        XCTAssertFalse(People.matches(x, "王"))  // zh-ok: Chinese UI text
        XCTAssertTrue(People.matches(x, "  "))
    }

    /// Names: the note first, then their name, then before the @; the round letter.
    func testNames() {
        XCTAssertEqual(People.displayName(remark: "  ", name: "王 \n 一", email: "w@x.example"), "王 一")  // zh-ok: Chinese UI text
        XCTAssertEqual(People.displayName(remark: nil, name: nil, email: "li.ming@example.com"), "li.ming")
        XCTAssertEqual(People.displayName(remark: nil, name: nil, email: nil), "·")
        XCTAssertEqual(People.initial("ming"), "M")
        XCTAssertEqual(People.initial("", email: "zoe@x.example"), "Z")
    }

    /// What is said before a request goes; nothing about whether they exist.
    func testAddChecks() {
        let c = [person("a", #","email":"li@x.example""#)]
        XCTAssertEqual(People.checkAdd("li@", me: "me@x.example", contacts: c, blockedEmails: []), .no("bad", nil))
        XCTAssertEqual(People.checkAdd("ME@x.example ", me: "me@x.example", contacts: c, blockedEmails: []), .no("self", nil))
        XCTAssertEqual(People.checkAdd("LI@x.example", me: "me@x.example", contacts: c, blockedEmails: []), .no("already", c[0]))
        XCTAssertEqual(People.checkAdd("bad@x.example", me: "me@x.example", contacts: c, blockedEmails: ["BAD@x.example"]), .no("blocked", nil))
        XCTAssertEqual(People.checkAdd(" New@X.example", me: "me@x.example", contacts: c, blockedEmails: []), .ok("new@x.example"))
        XCTAssertFalse(People.isEmail("a@b.c"))
    }

    /// A time line between lines five minutes apart and more.
    func testTimeLines() {
        let l = { (id: String, at: Double) in ChatLine(UIState.decode(Data(#"{"people":{"x":{"id":"\#(id)","at":\#(at)}}}"#.utf8)).people["x"]) }
        let items = ChatView.items([l("1", 0), l("2", 60_000), l("3", 60_000 + ChatView.gap)])
        XCTAssertEqual(items.map(\.id), ["t0", "1", "2", "t\(Int(60_000 + ChatView.gap))", "3"])
    }

    /// Which sentence rings: not a muted person's, not one my clone meets, not the conversation open in front.
    func testWhatRings() {
        let r = PeopleRing(UIState.decode(Data(#"{"people":{"r":{"id":"m1","kind":"msg","peer":"a","text":"在吗"}}}"#.utf8)).people["r"])  // zh-ok: Chinese UI text
        let me = person("a", #","tier":"me","name":"小王""#)  // zh-ok: Chinese UI text
        XCTAssertTrue(PeopleBell.rings(r, person: me, cloneOnline: true, openInFront: nil))
        XCTAssertFalse(PeopleBell.rings(r, person: me, cloneOnline: true, openInFront: "a"))
        XCTAssertFalse(PeopleBell.rings(r, person: person("a", #","notify":"decisions""#), cloneOnline: false, openInFront: nil))
        XCTAssertFalse(PeopleBell.rings(r, person: person("a"), cloneOnline: true, openInFront: nil))
        XCTAssertTrue(PeopleBell.rings(r, person: person("a"), cloneOnline: false, openInFront: nil))
        XCTAssertEqual(PeopleBell.text(r, person: me).title, "小王")  // zh-ok: Chinese UI text
        XCTAssertEqual(PeopleBell.text(r, person: me).body, "在吗")  // zh-ok: Chinese UI text
        let pic = PeopleRing(UIState.decode(Data(#"{"people":{"r":{"id":"m2","kind":"msg","peer":"a","file":"a.png","image":true}}}"#.utf8)).people["r"])
        XCTAssertEqual(PeopleBell.text(pic, person: me).body, L("p.contactChat.image"))
    }

    // The tier moves in a conversation, the phone's own examples (people/tierLog.test.ts).
    private func say(_ at: Double) -> ChatLine {
        ChatLine(UIState.decode(Data(#"{"people":{"l":{"id":"m\#(Int(at))","who":"them","kind":"text","text":"x","at":\#(at)}}}"#.utf8)).people["l"])
    }
    private func show(_ lines: [ChatLine], _ log: [TierMove], more: Bool = false) -> [String] {
        ChatView.withTierLines(lines, log, more: more).map { $0.kind == "note" ? $0.text ?? "" : $0.id }
    }
    private func mv(_ at: Double, _ from: String, _ to: String) -> TierMove { TierMove(at: at, from: from, to: to) }

    func testTierMovesEachSaysItsOwn() {
        let log = [mv(2, "receive", "me"), mv(4, "me", "receive"), mv(6, "receive", "receive_work"), mv(8, "receive_work", "receive"),
                   mv(10, "receive", "me"), mv(12, "me", "receive_work")]
        let w = { (k: String) in L("p.tp.clone." + k) }
        XCTAssertEqual(show([1, 3, 5, 7, 9, 11].map(say), log),
                       ["m1", w("movedMe"), "m3", w("movedOn"), "m5", w("movedWork"), "m7", w("movedReceive"), "m9", w("movedMe"), "m11", w("movedOnWork")])
    }

    func testTierMovesBackAndForthWithNobodyTalking() {
        let back = [mv(2, "receive", "me"), mv(3, "me", "receive")]
        XCTAssertEqual(show([say(1)], back), ["m1"])
        XCTAssertEqual(show([say(1)], back + [mv(4, "receive", "receive_work")]), ["m1", L("p.tp.clone.movedWork")])
        XCTAssertEqual(show([say(1), say(5)], back + [mv(6, "receive", "me")]), ["m1", "m5", L("p.tp.clone.movedMe")])
    }

    func testTierMovesBeforeLinesStillComing() {
        let log = [mv(2, "receive", "me")]
        XCTAssertEqual(show([say(5)], log, more: true), ["m5"])
        XCTAssertEqual(show([say(5)], log), [L("p.tp.clone.movedMe"), "m5"])
        XCTAssertEqual(show([], log), [L("p.tp.clone.movedMe")])
        XCTAssertEqual(show([say(5)], []), ["m5"])
    }

    func testNotDeliveredWhenTheyCantGetIt() {
        let l = ChatLine(UIState.decode(Data(#"{"people":{"l":{"id":"m","who":"me","kind":"text","text":"x","at":1,"state":"failed"}}}"#.utf8)).people["l"])
        XCTAssertEqual(ChatView.stateWords(l, name: "小明")?.0, L("p.contactChat.failed"))  // zh-ok: Chinese UI text
        XCTAssertEqual(ChatView.stateWords(l, name: "小明", stuck: true)?.0, L("p.contactChat.notDelivered"))  // zh-ok: Chinese UI text
        XCTAssertEqual(ChatView.stateWords(l, name: "小明", stuck: true)?.bad, false)  // zh-ok: Chinese UI text
    }
}
