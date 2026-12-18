// Waking the clone: the core's own sentences are all there and say the same, the core's samples are read, what is tapped is
// handed over with the question it is for and only once, the address's rules, the keys, and the card that is saved.

import AppKit
import CoreImage
import SwiftUI
import XCTest
@testable import CouchShip

@MainActor
final class CloneSetupTests: XCTestCase {
    private var samples: URL { LaunchRepo.root.appendingPathComponent("docs/protocol/samples/people/ui") }

    private func part(_ clone: Any, _ profile: Any = ["name": "周宁"]) throws -> StateStore.ClonePart {  // zh-ok: Chinese UI text
        let s = UIState.decode(try JSONSerialization.data(withJSONObject: ["clone": clone, "profile": profile]))
        return .init(profile: s.profile, clone: s.clone)
    }
    private func state(_ setup: [String: Any]) throws -> CloneState { CloneState(try part(["setup": setup])) }
    private func sample(_ name: String) throws -> [String: Any] {
        try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: samples.appendingPathComponent("state.clone.setup.\(name).json"))) as? [String: Any])
    }

    // ------------------------------------------------------------------ words

    /// Every sentence the core wrote is in the app, the Chinese word for word the core's.
    func testTheCoresSentencesAreAllHere() throws {
        let d = try Data(contentsOf: LaunchRepo.root.appendingPathComponent("docs/protocol/clone-setup-words.zh-CN.json"))
        let words = try XCTUnwrap(JSONSerialization.jsonObject(with: d) as? [String: String])
        XCTAssertGreaterThan(words.count, 450)
        for lang in AppLanguage.codes {
            let b = try XCTUnwrap(Bundle(path: try XCTUnwrap(Bundle.main.path(forResource: lang, ofType: "lproj"))))
            for (k, zh) in words {
                let s = b.localizedString(forKey: "cw." + k, value: nil, table: nil)
                XCTAssertNotEqual(s, "cw." + k, "\(lang) has no \(k)")
                if lang == "zh-Hans" { XCTAssertEqual(s, zh, k) }
                for hole in ["{0}", "{1}"] { XCTAssertEqual(s.contains(hole), zh.contains(hole), "\(lang) \(k)") }
            }
        }
    }

    func testWordsAreFilledIn() {
        XCTAssertEqual(CloneWords.fill("{0}这件事，你是哪种？", ["做饭"]), "做饭这件事，你是哪种？")  // zh-ok: Chinese UI text
        XCTAssertEqual(CloneWords.fill("替你招呼：{0}。", ["用的人", "想合作的人"]), "替你招呼：\(CloneWords.list(["用的人", "想合作的人"]))。")  // zh-ok: Chinese UI text
        XCTAssertEqual(CloneWords.fill("问「{0}」，说：{1}", ["a", "b"]), "问「a」，说：b")  // zh-ok: Chinese UI text
        // A name this app does not know, or none: as it came.
        XCTAssertEqual(CloneWords.say("from.a.newer.core", "新的一句"), "新的一句")  // zh-ok: Chinese UI text
        XCTAssertEqual(CloneWords.say("", "模型写的"), "模型写的")  // zh-ok: Chinese UI text
        guard Bundle.main.preferredLocalizations.first == "zh-Hans" else { return }
        let w = { (t: String) in CloneWord(.obj(["text": .str(t), "key": .str("")])) }
        XCTAssertEqual(CloneWords.say("insight.2", "", [w("周末闲不住，总想出门转转。"), w("吃饭爱尝鲜。")]), "你周末闲不住，总想出门转转；吃饭爱尝鲜。")  // zh-ok: Chinese UI text
        XCTAssertEqual(CloneWords.say("line.tone", "", [w("随和一点")]), "说话随和。")  // zh-ok: Chinese UI text
    }

    func testALongSentenceIsCutAtItsComma() {
        XCTAssertEqual(CloneWords.balanced("你闲不住、爱尝鲜，被放鸽子也能自己玩得挺开心。", line: 17), "你闲不住、爱尝鲜，\n被放鸽子也能自己玩得挺开心。")  // zh-ok: Chinese UI text
        XCTAssertEqual(CloneWords.balanced("你爱热闹，也坐得住。", line: 17), Fmt.noOrphan("你爱热闹，也坐得住。"))  // zh-ok: Chinese UI text
        XCTAssertFalse(CloneWords.balanced("You can’t sit still at weekends, always out and about.", line: 17).contains("\n"))
    }

    /// The address box hands back what it was given: that is not typing, nothing is asked.
    func testTheAddressBoxAlone() {
        let flow = CloneFlow(StateStore(client: CoreClient(socketPath: "/tmp/none", version: "0")))
        let a = CloneAnswer()
        a.fill("zhouning", flow)
        XCTAssertEqual(a.check, .free)
        a.type("zhouning", flow)
        XCTAssertEqual(a.check, .free)
        a.type("Zhou", flow)
        XCTAssertEqual(a.name, "zhou")
        XCTAssertEqual(a.check, .said(L("clone.addressShort")))
        // His own stays, whatever is thought of later.
        a.fill("ningzhou", flow)
        XCTAssertEqual(a.name, "zhou")
    }

    /// The colour comes back with the answers (the sweep's pictures do not draw it).
    func testHisColours() throws {
        guard let dir = ProcessInfo.processInfo.environment["CS_LAYOUT_DIR"] else { return }
        CloneFace.shared.image = LayoutSweepTests.face
        defer { CloneFace.shared.image = nil }
        let looks = [CloneLook(color: 0, asleep: true)] + [0.1, 0.3, 0.5, 0.7, 0.9, 1].map { CloneLook(color: $0) }
        let r = ImageRenderer(content: HStack(spacing: 30) { ForEach(0..<looks.count, id: \.self) { CloneFaceView(owner: "周宁", look: looks[$0]).frame(width: 120, height: 120) } }.padding(40).background(.white))  // zh-ok: Chinese UI text
        r.scale = 2
        try NSBitmapImageRep(cgImage: XCTUnwrap(r.cgImage)).representation(using: .png, properties: [:])?.write(to: URL(fileURLWithPath: dir).appendingPathComponent("face-colours.png"))
    }

    // ------------------------------------------------------------------ the state

    func testTheSamplesAreRead() throws {
        var seen = Set<String>()
        for f in try FileManager.default.contentsOfDirectory(atPath: samples.path) where f.hasPrefix("state.clone.setup.") {
            let raw = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: samples.appendingPathComponent(f))) as? [String: Any])
            let s = CloneState(try part(raw))
            let screen = try XCTUnwrap(s.screen, f)
            seen.insert(screen)
            XCTAssertFalse(s.here.isEmpty, f)
            switch screen {
            case "question":
                let q = try XCTUnwrap(s.question, f)
                if q.id == nil { XCTAssertTrue(s.thinking, f); XCTAssertNotNil(q.above, f); continue }
                XCTAssertFalse(q.options.isEmpty, f)
                XCTAssertTrue(q.kind == "insight" || !q.title.isEmpty, f)
                XCTAssertFalse(q.title.contains("{"), f)
            case "page": XCTAssertFalse(try XCTUnwrap(s.about, f).daily.isEmpty, f)
            case "address": XCTAssertEqual(s.ideas.first, "zhouning")
            case "poster": XCTAssertEqual(s.poster?.url, "https://openpeas.com/u/ning.zhou")
            default: break
            }
        }
        XCTAssertEqual(seen, ["hello", "question", "page", "address", "poster"])
        XCTAssertNotNil(CloneState(try part(sample("trouble"))).trouble)
    }

    /// Nothing there (no phone connected): no card, no way in.
    func testWithoutContactsThereIsNoCard() throws {
        let store = StateStore(client: CoreClient(socketPath: "/tmp/none", version: "0"))
        store.show(UIState())
        XCTAssertFalse(CloneHomeCard.shows(store, hidden: ""))
        XCTAssertFalse(CloneState(store).there)
    }

    /// No phone connected: the card is there all the same and says what comes first; its × counts for this card alone.
    func testWithoutAPhoneTheCardSaysToConnectOne() throws {
        let store = StateStore(client: CoreClient(socketPath: "/tmp/none", version: "0"))
        func show(_ setup: [String: Any]) throws { store.show(UIState.decode(try JSONSerialization.data(withJSONObject: ["screen": "mini", "setup": setup]))) }
        try show(["phoneLater": true])
        XCTAssertTrue(CloneHomeCard.shows(store, hidden: ""))
        XCTAssertTrue(CloneHomeCard.shows(store, hidden: "asleep,waking"))
        XCTAssertFalse(CloneHomeCard.shows(store, hidden: "phone"))
        // Connected, the clone not heard of yet: not for a moment “Connect phone”.
        try show(["phoneLater": false])
        XCTAssertFalse(CloneHomeCard.shows(store, hidden: ""))
    }

    /// The app opened again halfway through (its Dock icon, “Open Main Window”): on with the waking, no home page over it.
    func testOpeningTheAppHalfwayStaysWithTheWaking() {
        let w = CloneWindow.shared, app = AppDelegate()
        w.instead = { _, _ in }
        defer { w.close(); w.instead = nil }
        w.open(StateStore(client: CoreClient(socketPath: "/tmp/none", version: "0")), MainRoute())
        let before = NSApp.windows.count
        XCTAssertFalse(app.applicationShouldHandleReopen(NSApp, hasVisibleWindows: true))
        app.openMainAction()
        XCTAssertEqual(NSApp.windows.count, before)
    }

    /// The picture is cut around the face, inside what there is; a small face comes nearer; none, the middle.
    func testThePictureIsCutAroundTheFace() {
        let s = CGSize(width: 900, height: 1600)
        XCTAssertEqual(FacePick.square(s, face: nil), CGRect(x: 0, y: 350, width: 900, height: 900))
        XCTAssertEqual(FacePick.square(s, face: CGRect(x: 300, y: 100, width: 320, height: 320)), CGRect(x: 0, y: 0, width: 900, height: 900))
        XCTAssertEqual(FacePick.square(s, face: CGRect(x: 700, y: 800, width: 100, height: 100)), CGRect(x: 600, y: 700, width: 300, height: 300))
        for f in [CGRect(x: 0, y: 0, width: 90, height: 90), CGRect(x: 810, y: 1510, width: 90, height: 90), CGRect(x: 0, y: 0, width: 900, height: 1600)] {
            XCTAssertTrue(CGRect(origin: .zero, size: s).contains(FacePick.square(s, face: f)), "\(f)")
        }
    }

    /// What is sent is what the service and the phone take: a JPEG, 256 a side, 40 KB at most, whatever was picked.
    func testThePictureIsSmallEnough() async throws {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent("face-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: dir) }
        // Noise: nothing is harder to make small.
        let r = try XCTUnwrap(NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: 700, pixelsHigh: 500, bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0))
        for i in 0..<(r.bytesPerRow * 500) { r.bitmapData?[i] = .random(in: 0...255) }
        let u = dir.appendingPathComponent("a.png")
        try XCTUnwrap(r.representation(using: .png, properties: [:])).write(to: u)
        let made = await FacePick.make(u)
        let d = try XCTUnwrap(made)
        XCTAssertLessThanOrEqual(d.count, FacePick.most)
        XCTAssertEqual(Array(d.prefix(3)), [0xff, 0xd8, 0xff])
        let i = try XCTUnwrap(NSBitmapImageRep(data: d))
        XCTAssertEqual([i.pixelsWide, i.pixelsHigh], [256, 256])
        let bad = dir.appendingPathComponent("b.jpg")
        try Data("not a picture".utf8).write(to: bad)
        let none = await FacePick.make(bad)
        XCTAssertNil(none)
    }

    /// “Next” at the end of the first run: it waits for the core to have a clone, and only one to be woken here is gone on to.
    func testTheFirstRunGoesOnToOneStillAsleep() async throws {
        func store(_ clone: [String: Any]) throws -> StateStore {
            let s = StateStore(client: CoreClient(socketPath: "/tmp/none", version: "0"))
            s.show(UIState.decode(try JSONSerialization.data(withJSONObject: ["clone": clone, "profile": ["name": "周宁"]])))  // zh-ok: Chinese UI text
            return s
        }
        let asleep: [String: Any] = ["setup": ["stage": "asleep"]]
        let now = await AppDelegate.canWake(try store(asleep), tries: 1)
        XCTAssertTrue(now)
        let woken = await AppDelegate.canWake(try store(["awakened": true, "setup": ["stage": "awake"]]), tries: 1)
        XCTAssertFalse(woken)
        let none = StateStore(client: CoreClient(socketPath: "/tmp/none", version: "0"))
        let never = await AppDelegate.canWake(none, tries: 2)
        XCTAssertFalse(never)
        // The core starts over for the account: it comes a little later.
        Task { try? await Task.sleep(for: .milliseconds(400)); none.show(UIState.decode(try JSONSerialization.data(withJSONObject: ["clone": asleep, "profile": ["name": "周宁"]]))) }  // zh-ok: Chinese UI text
        let later = await AppDelegate.canWake(none, tries: 20)
        XCTAssertTrue(later)
    }

    func testTheCardIsThereUntilItIsAwakeOrPutAway() throws {
        let store = StateStore(client: CoreClient(socketPath: "/tmp/none", version: "0"))
        // Asleep everywhere it lives nowhere: `home_here` is false, and the card is there all the same.
        func show(_ stage: String, awakened: Bool = false) throws {
            var s = UIState()
            s.clone = try part(["setup": ["stage": stage], "awakened": awakened, "home_here": stage == "awake"]).clone
            store.show(s)
        }
        try show("asleep")
        XCTAssertTrue(CloneHomeCard.shows(store, hidden: ""))
        XCTAssertFalse(CloneHomeCard.shows(store, hidden: "asleep"))
        // Halfway through it is said once more.
        try show("waking")
        XCTAssertTrue(CloneHomeCard.shows(store, hidden: "asleep"))
        XCTAssertFalse(CloneHomeCard.shows(store, hidden: "asleep,waking"))
        try show("asleep", awakened: true)
        XCTAssertFalse(CloneHomeCard.shows(store, hidden: ""), "awake on another computer")
        try show("awake", awakened: true)
        XCTAssertFalse(CloneHomeCard.shows(store, hidden: ""))
    }

    /// Only the clone's part changed: it is laid over what was there, and taken away when it goes.
    func testTheStateInParts() throws {
        let one = try XCTUnwrap(StateDelta.take(Data(#"{"version":2,"clone":{"name":"小宁"},"profile":{"name":"周宁"}}"#.utf8), over: UIState())).0  // zh-ok: Chinese UI text
        XCTAssertEqual(one.clone["name"].string, "小宁")  // zh-ok: Chinese UI text
        let same = try XCTUnwrap(StateDelta.take(Data(#"{"version":3,"badge":1}"#.utf8), over: one)).0
        XCTAssertEqual(same.clone["name"].string, "小宁")  // zh-ok: Chinese UI text
        let gone = try XCTUnwrap(StateDelta.take(Data(#"{"version":4,"clone":null,"profile":null}"#.utf8), over: same)).0
        XCTAssertTrue(gone.clone.isNull)
    }

    // ------------------------------------------------------------------ what is handed over

    private func written(_ f: URL, _ n: Int) async throws -> [[String: Any]] {
        for _ in 0..<40 {
            let l = ((try? String(contentsOf: f, encoding: .utf8)) ?? "").split(separator: "\n")
            if l.count >= n { return try l.map { try XCTUnwrap(JSONSerialization.jsonObject(with: Data($0.utf8)) as? [String: Any]) } }
            try await Task.sleep(for: .milliseconds(50))
        }
        return []
    }

    func testAnAnswerSaysWhichQuestionAndGoesOnce() async throws {
        let fake = try CloneFakeCore()
        let flow = CloneFlow(StateStore(client: CoreClient(socketPath: fake.socket, version: "0.0.0")))
        let gender = try XCTUnwrap(CloneState(part(sample("gender"))).question)
        // Tapped twice before the core said anything: one answer.
        flow.answer(gender, chose: [1], keepQuiet: false)
        flow.answer(gender, chose: [0], keepQuiet: true)
        var sent = try await written(fake.actions, 1)
        try await Task.sleep(for: .milliseconds(300))
        sent = try await written(fake.actions, 1)
        XCTAssertEqual(sent.count, 1)
        let a = try XCTUnwrap(sent[0]["answer"] as? [String: Any])
        XCTAssertEqual(sent[0]["type"] as? String, "clone.setup.answer")
        XCTAssertEqual(a["question_id"] as? String, "q_1")
        XCTAssertEqual(a["chose"] as? [Int], [1])
        XCTAssertEqual(a["keep_quiet"] as? Bool, false)
        XCTAssertNil(a["text"])
        // The state moved on: the next one goes. Skipping says only which question.
        flow.arrived()
        flow.answer(try XCTUnwrap(CloneState(part(sample("either"))).question))
        sent = try await written(fake.actions, 2)
        XCTAssertEqual(Set(try XCTUnwrap(sent[1]["answer"] as? [String: Any]).keys), ["question_id"])
        flow.arrived()
        // What goes on from a screen says from which.
        flow.next("know")
        _ = try await written(fake.actions, 3)
        flow.arrived()
        flow.more("know")
        sent = try await written(fake.actions, 4)
        XCTAssertEqual(sent[2]["from"] as? String, "know")
        XCTAssertEqual(sent[3]["type"] as? String, "clone.setup.more")
        XCTAssertEqual(sent[3]["from"] as? String, "know")
    }

    /// The server gives IDs: the address screen says to get one on the phone, no box (`id_on_phone`).
    func testTheAddressIsTheIDFromThePhone() throws {
        XCTAssertTrue(try state(["stage": "setting", "screen": "address", "id_on_phone": true]).idOnPhone)
        XCTAssertFalse(try state(["stage": "setting", "screen": "address", "address": ["ideas": ["zhouning"]]]).idOnPhone)
        XCTAssertFalse(L("clone.addressIdPhone").hasPrefix("clone."))
        XCTAssertFalse(L("clone.idReady").hasPrefix("clone."))
    }

    func testWhatWentWrongIsSaid() {
        XCTAssertNil(CloneReply(["ok": false, "error": "gone"]).text, "tapped twice: the new state says it")
        XCTAssertNil(CloneReply(["ok": false, "error": "not_now"]).text)
        XCTAssertNil(CloneReply(["ok": true]).text)
        for e in ["sensitive", "not_readable", "project_folder", "no_file", "offline", "too_fast", "terms", "bad_request", "no_people", "not_home", "store", "something_new"] {
            let t = CloneReply(["ok": false, "error": e]).text
            XCTAssertNotNil(t, e)
            XCTAssertFalse(t?.hasPrefix("clone.") ?? true, e)
        }
        XCTAssertEqual(CloneReply(nil).error, "unreachable")
        // The server gives IDs and the address is asked here: get it on the phone, not “Didn't work out”.
        XCTAssertEqual(CloneReply(["ok": false, "error": "use_phone"]).text, L("clone.err.usePhone"))
        XCTAssertNotEqual(CloneReply(["ok": false, "error": "use_phone"]).text, L("clone.err.failed"))
        XCTAssertTrue(CloneReply(["ok": false, "error": "sensitive", "what": ["id_number"]]).text?.contains(L("clone.kind.id_number")) ?? false)
    }

    /// Words written and not handed over are there again, also after the page was closed.
    func testDraftsStay() throws {
        let q = try XCTUnwrap(CloneState(part(sample("tone"))).question)
        let a = CloneAnswer()
        a.take(q)
        a.writing = true
        a.text = "看心情呀"  // zh-ok: Chinese UI text
        let b = CloneAnswer()
        b.take(q)
        XCTAssertEqual(b.text, "看心情呀")  // zh-ok: Chinese UI text
        XCTAssertTrue(b.writing)
        CloneFlow.drafts = [:]
    }

    func testWhenItCanGoOn() throws {
        let flow = CloneFlow(StateStore(client: CoreClient(socketPath: "/tmp/none", version: "0")))
        func go(_ name: String, _ set: (CloneAnswer) -> Void) throws -> CloneGo {
            let s = CloneState(try part(sample(name))), a = CloneAnswer()
            a.take(s.question)
            set(a)
            return CloneGo(s: s, q: try XCTUnwrap(s.question), ans: a, flow: flow)
        }
        XCTAssertFalse(try go("gender") { _ in }.ready, "nothing picked yet")
        XCTAssertTrue(try go("gender") { $0.picked = [0] }.ready)
        XCTAssertTrue(try go("does") { _ in }.ready, "the first three are ticked already")
        XCTAssertFalse(try go("does") { $0.picked = [] }.ready)
        XCTAssertFalse(try go("either") { _ in }.shows, "either of two goes on by itself")
        XCTAssertTrue(try go("tone") { $0.writing = true; $0.text = "嗯" }.ready)  // zh-ok: Chinese UI text
        CloneFlow.drafts = [:]
    }

    // ------------------------------------------------------------------ the address, the list, the keys

    func testTheAddressRules() {
        XCTAssertNil(CloneAnswer.rule("ning.zhou"))
        XCTAssertNil(CloneAnswer.rule("Zhou-Ning_1"))
        XCTAssertEqual(CloneAnswer.rule("ning"), "too_short")
        XCTAssertEqual(CloneAnswer.rule("周宁周宁周宁"), "bad_chars")  // zh-ok: Chinese UI text
        XCTAssertEqual(CloneAnswer.rule("ning zhou"), "bad_chars")
        XCTAssertEqual(CloneAnswer.rule(".ningzhou"), "bad_edge")
        XCTAssertEqual(CloneAnswer.rule(String(repeating: "a", count: 31)), "too_long")
        for r in ["taken", "too_short", "reserved", "bad_chars", "bad_edge", "too_long"] { XCTAssertFalse(CloneAnswer.say(r).hasPrefix("clone."), r) }
    }

    func testListsAreCutAtCommas() {
        XCTAssertEqual(CloneAboutScreen.split("客户、同行， 记者;朋友\n"), ["客户、同行， 记者", "朋友"])  // zh-ok: Chinese UI text
        XCTAssertEqual(CloneAboutScreen.split("客户、同行， 记者"), ["客户", "同行", "记者"])  // zh-ok: Chinese UI text
        // What is put together is taken apart the same.
        for w in [["回答怎么用、收不收费", "收问题和意见"], ["用的人", "想合作的人"], ["a, b", "c"]] { XCTAssertEqual(CloneAboutScreen.split(CloneWords.list(w)), w) }  // zh-ok: Chinese UI text
    }

    func testTheArrows() {
        typealias K = CloneKeys
        // Five cards in threes, then two links.
        XCTAssertEqual(K.move(nil, .down, 5, 3, 7), 0)
        XCTAssertEqual(K.move(0, .right, 5, 3, 7), 1)
        XCTAssertEqual(K.move(0, .down, 5, 3, 7), 3)
        XCTAssertEqual(K.move(2, .down, 5, 3, 7), 4, "a short last row: its last one")
        XCTAssertEqual(K.move(3, .down, 5, 3, 7), 5)
        XCTAssertEqual(K.move(5, .down, 5, 3, 7), 6)
        XCTAssertEqual(K.move(6, .down, 5, 3, 7), 6)
        XCTAssertEqual(K.move(5, .up, 5, 3, 7), 4)
        XCTAssertEqual(K.move(4, .up, 5, 3, 7), 1)
        XCTAssertEqual(K.move(0, .up, 5, 3, 7), 0)
        XCTAssertNil(K.move(nil, .down, 0, 1, 0))
    }

    func testCardsToARow() {
        func n(_ w: CGFloat, _ count: Int, _ z: CloneCardSize) -> Int { CloneGrid.columns(w, count: count, width: z.width, least: z.least, gap: z.gap, most: z == .small ? 4 : 3) }
        XCTAssertEqual(n(860, 2, .big), 2)
        XCTAssertEqual(n(492, 2, .big), 2, "two still side by side on the narrowest page")
        XCTAssertEqual(n(860, 4, .small), 4)
        XCTAssertEqual(n(492, 4, .small), 2, "four: two and two")
        XCTAssertEqual(n(860, 5, .line(270)), 3)
        XCTAssertEqual(n(492, 3, .line(270)), 2)
    }

    // ------------------------------------------------------------------ the card

    /// 1080 by 1920, and a phone reads the address off it.
    func testTheCardIsReadByAPhone() throws {
        let url = "https://openpeas.com/u/zhouning"
        let png = try XCTUnwrap(ClonePoster.png(name: "周宁", url: url))  // zh-ok: Chinese UI text
        let rep = try XCTUnwrap(NSBitmapImageRep(data: png))
        XCTAssertEqual(rep.pixelsWide, 1080)
        XCTAssertEqual(rep.pixelsHigh, 1920)
        let d = try XCTUnwrap(CIDetector(ofType: CIDetectorTypeQRCode, context: nil, options: [CIDetectorAccuracy: CIDetectorAccuracyHigh]))
        let found = d.features(in: try XCTUnwrap(CIImage(data: png))).compactMap { ($0 as? CIQRCodeFeature)?.messageString }
        XCTAssertEqual(found, [url])
        if let dir = ProcessInfo.processInfo.environment["CS_LAYOUT_DIR"] { try png.write(to: URL(fileURLWithPath: dir).appendingPathComponent("poster-saved.png")) }
    }
}

/// The fake core, answering `ok` and writing down what it was given.
private final class CloneFakeCore {
    let dir: URL, socket: String, actions: URL
    private let process = Process()

    init() throws {
        let bin = Bundle(for: CloneSetupTests.self).resourceURL!.appendingPathComponent("couchship-fake-core")
        dir = URL(fileURLWithPath: NSTemporaryDirectory()).appendingPathComponent("ppclone-\(UUID().uuidString.prefix(8))")
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        socket = dir.appendingPathComponent("run/ui.sock").path
        actions = dir.appendingPathComponent("actions.jsonl")
        let state = dir.appendingPathComponent("state.json")
        try "{}".write(to: state, atomically: true, encoding: .utf8)
        process.executableURL = bin
        process.arguments = ["--socket", socket, "--state", state.path, "--actions", actions.path, "--version", "0.0.0"]
        try process.run()
        for _ in 0..<100 where !FileManager.default.fileExists(atPath: socket) { Thread.sleep(forTimeInterval: 0.1) }
    }

    deinit {
        process.terminate()
        try? FileManager.default.removeItem(at: dir)
    }

    /// The breathing picture as it is on his Mac, not the still one the pictures are taken of: twice its size and over the
    /// title until 2026-12-13, growing out of a corner, and no picture showed it.
    @MainActor func testTheBreathingPictureIsTheSizeAskedFor() async throws {
        let w = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 400, height: 400), styleMask: [.borderless], backing: .buffered, defer: false)
        w.isReleasedWhenClosed = false
        let v = NSHostingView(rootView: Breath(owner: "宁", look: CloneLook(color: 1)).frame(width: 150, height: 150).frame(width: 400, height: 400).background(Color.white))  // zh-ok: Chinese UI text
        w.contentView = v
        w.orderBack(nil)
        defer { w.close() }
        v.layoutSubtreeIfNeeded()
        try await Task.sleep(for: .milliseconds(500))

        func find(_ x: NSView) -> Breath.Host? { x as? Breath.Host ?? x.subviews.lazy.compactMap(find).first }
        let host = try XCTUnwrap(find(v)), inner = try XCTUnwrap(host.inner), l = try XCTUnwrap(inner.layer)
        XCTAssertEqual(host.bounds.width, 150, accuracy: 0.5)
        // The orange of the round: from edge to edge what was asked for.
        let rep = try XCTUnwrap(inner.bitmapImageRepForCachingDisplay(in: inner.bounds))
        inner.cacheDisplay(in: inner.bounds, to: rep)
        let k = CGFloat(rep.pixelsWide) / inner.bounds.width, y = rep.pixelsHigh / 2
        let solid = (0..<rep.pixelsWide).filter { x in (rep.colorAt(x: x, y: y)?.usingColorSpace(.sRGB)).map { $0.alphaComponent > 0.95 && $0.redComponent - $0.blueComponent > 0.2 } ?? false }
        XCTAssertEqual(CGFloat(try XCTUnwrap(solid.last) - solid[0]) / k, 150, accuracy: 3)
        // Grown, its middle is where it was.
        let t = try XCTUnwrap((l.animation(forKey: "breath") as? CABasicAnimation)?.toValue as? CATransform3D)
        let was = l.frame
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        l.transform = t
        let now = l.frame
        l.transform = CATransform3DIdentity
        CATransaction.commit()
        XCTAssertEqual(now.midX, was.midX, accuracy: 0.5)
        XCTAssertEqual(now.midY, was.midY, accuracy: 0.5)
        XCTAssertGreaterThan(now.width, was.width + 5)
    }
}
