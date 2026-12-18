// “Your clone” in Settings: the core's sample is read, a change shows at once and goes back when refused, the list of files goes
// whole and one after the other, an address is made whole, and the picture of a page loads nothing and runs nothing.

import AppKit
import SwiftUI
import WebKit
import XCTest
@testable import CouchShip

/// A core that answers what the test says, over a real socket, and keeps what it was handed.
private final class FakeCore: @unchecked Sendable {
    let path: String
    private let fd: Int32
    private let lock = NSLock()
    private var got: [[String: Any]] = []
    private var answer: ([String: Any]) -> [String: Any]
    var asked: [[String: Any]] { lock.withLock { got } }

    init(_ answer: @escaping ([String: Any]) -> [String: Any]) throws {
        self.answer = answer
        path = "/tmp/cs-\(UUID().uuidString.prefix(8)).sock"
        fd = socket(AF_UNIX, SOCK_STREAM, 0)
        var a = sockaddr_un()
        a.sun_family = sa_family_t(AF_UNIX)
        withUnsafeMutableBytes(of: &a.sun_path) { p in path.utf8CString.withUnsafeBytes { p.copyMemory(from: UnsafeRawBufferPointer(rebasing: $0[..<min($0.count, p.count)])) } }
        let ok = withUnsafePointer(to: &a) { $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { bind(fd, $0, socklen_t(MemoryLayout<sockaddr_un>.size)) } }
        guard ok == 0, listen(fd, 16) == 0 else { throw CocoaError(.fileWriteUnknown) }
        Thread.detachNewThread { [self] in while true { let c = accept(fd, nil, nil); if c < 0 { return }; serve(c); close(c) } }
    }
    deinit { close(fd); unlink(path) }

    private func serve(_ c: Int32) {
        var d = Data(), b = [UInt8](repeating: 0, count: 65536)
        func body() -> Data? {
            guard let h = d.range(of: Data("\r\n\r\n".utf8)) else { return nil }
            let head = String(decoding: d[..<h.lowerBound], as: UTF8.self).lowercased()
            let n = head.components(separatedBy: "content-length:").dropFirst().first.flatMap { Int($0.prefix { $0 != "\r" }.trimmingCharacters(in: .whitespaces)) } ?? 0
            return d.count - h.upperBound >= n ? d[h.upperBound...] : nil
        }
        while body() == nil { let n = read(c, &b, b.count); if n <= 0 { return }; d.append(contentsOf: b[..<n]) }
        let a = (try? JSONSerialization.jsonObject(with: body()!) as? [String: Any]) ?? [:]
        lock.withLock { got.append(a) }
        let out = (try? JSONSerialization.data(withJSONObject: answer(a))) ?? Data()
        var whole = Data("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: \(out.count)\r\nConnection: close\r\n\r\n".utf8)
        whole.append(out)
        whole.withUnsafeBytes { p in var at = 0; while at < p.count { let n = write(c, p.baseAddress! + at, p.count - at); if n <= 0 { return }; at += n } }
    }
}

@MainActor
final class CloneSettingsTests: XCTestCase {
    private func sample(_ name: String) throws -> [String: Any] {
        let u = LaunchRepo.root.appendingPathComponent("docs/protocol/samples/people/ui/\(name).json")
        return try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: u)) as? [String: Any])
    }
    private func store(_ sock: String = "/nowhere", _ clone: [String: Any]? = nil) throws -> StateStore {
        let s = StateStore(client: CoreClient(socketPath: sock, version: "0.0.0"))
        try show(s, clone)
        return s
    }
    /// The state the core would have sent: the sample, with `clone` in it.
    private func show(_ s: StateStore, _ clone: [String: Any]? = nil) throws {
        var all = try sample("state.clone")
        if let clone { all["clone"] = (all["clone"] as! [String: Any]).merging(clone) { _, b in b } }
        s.show(UIState.decode(try JSONSerialization.data(withJSONObject: all)))
    }
    private func wait(_ what: String, _ ok: () -> Bool) async throws {
        let end = Date().addingTimeInterval(8)
        while !ok() {
            if Date() > end { return XCTFail("waited for \(what)") }
            try await Task.sleep(for: .milliseconds(20))
        }
    }

    // ------------------------------------------------------------------ reading

    func testTheCoresSampleIsRead() throws {
        let c = CloneSettings(try store())
        XCTAssertEqual(c.address, "openpeas.com/u/ning.dev")
        XCTAssertTrue(c.chitchat && c.approval)
        XCTAssertNil(c.job)
        XCTAssertEqual([c.perVisitor, c.perDay, c.visitorLimit, c.totalLimit], [3, 20, 50, 500])
        XCTAssertEqual(c.does["follow_up"], false)
        XCTAssertEqual(c.does["accept_files"], true)
        XCTAssertEqual(c.prices, [.init(item: "mini programs", price: "from 8000")])
        XCTAssertEqual(c.people.first?.facts.map(\.id), ["f_1", "f_2"])
        XCTAssertEqual(c.people.first?.web, true)
        XCTAssertEqual(c.learned.first?.answer, "Yes on weekends, for an extra 200")
        XCTAssertEqual(c.reach, ["all": 12, "app": 5, "web": 7])
        XCTAssertEqual(c.quiz.first?.on, true)
        XCTAssertEqual(c.pages.first?.who, "Wang Yi")
    }

    /// What is on and off when nothing was said.
    func testDefaultsWhenTheCoreSaysNothing() {
        let c = CloneSettings(.obj([:]))
        XCTAssertTrue(c.chitchat && c.approval)
        XCTAssertFalse(c.judges)
        XCTAssertEqual(c.skills, ["game": true, "page": true, "intro": true, "quiz": true])
        XCTAssertEqual([c.perVisitor, c.perDay], [3, 20])
        XCTAssertEqual(c.does["follow_up"], false)
    }

    func testAMenuHasWhatIsSetNow() {
        XCTAssertEqual(CloneSettings.choices([20, 50], now: 50), [20, 50])
        XCTAssertEqual(CloneSettings.choices([20, 50], now: 30, free: true), [20, 30, 50, nil])
        XCTAssertEqual(CloneSettings.choices([20, 50], now: nil, free: true), [20, 50, nil])
    }

    func testAPageThatIsOnlyAPicture() throws {
        let j: (String) -> JSON = { try! JSONDecoder().decode(JSON.self, from: Data($0.utf8)) }
        let now = try XCTUnwrap(ISO.date("2026-12-12T00:00:00Z"))
        let p = CloneMade(j(#"{"page_id":"pg_1","title":"t","for":"王一","url":"https://x.example/p/1","expires_at":"2026-12-13T12:00:00Z","view":"shot","shot_why":"reported"}"#))  // zh-ok: Chinese UI text
        XCTAssertEqual(p.shotWhy, "reported")
        XCTAssertEqual(p.left(now), L("cset.daysLeft %lld", 2))
        XCTAssertNil(CloneMade(j(#"{"page_id":"pg_1","view":"page"}"#)).shotWhy)
        // Only a web page is ever opened.
        XCTAssertNil(CloneMade(j(#"{"page_id":"pg_1","url":"file:///etc/hosts"}"#)).url)
    }

    // ------------------------------------------------------------------ changing

    func testAChangeShowsAtOnceAndGoesBackWhenRefused() async throws {
        let core = try FakeCore { a in a["chitchat"] != nil ? ["ok": true] : ["ok": false, "error": "offline"] }
        let e = CloneEdit(try store(core.path))
        e.set("chitchat", ["chitchat": false], shown: false)
        XCTAssertFalse(e.on("chitchat", true), "before any answer")
        try await wait("saved") { e.done == "chitchat" }
        XCTAssertEqual(core.asked.last?["type"] as? String, "clone.settings.set")
        XCTAssertEqual(core.asked.last?["chitchat"] as? Bool, false)
        e.set("online", ["online": true], shown: true, type: "clone.online.set")
        XCTAssertTrue(e.on("online", false))
        try await wait("refused") { e.problem?.at == "online" }
        XCTAssertFalse(e.on("online", false), "back as it was")
        XCTAssertEqual(e.problem?.text, L("clone.err.offline"))
    }

    /// “Saved”, then something else changes before the state has this: what it was does not flash by.
    func testWhatWasSetStaysUntilTheStateSaysTheSame() async throws {
        let core = try FakeCore { _ in ["ok": true] }
        let st = try store(core.path), e = CloneEdit(st)
        e.least = .milliseconds(50)
        XCTAssertTrue(e.on("chitchat", true))
        e.set("chitchat", ["chitchat": false], shown: false)
        try await wait("saved") { e.done == "chitchat" }
        // Other news, with the old value of this still in it; drawn again.
        try show(st, ["today": ["msgs": 38, "builds": 2], "chitchat": true])
        for _ in 0..<15 {
            XCTAssertFalse(e.on("chitchat", CloneSettings(st).chitchat), "flashed back")
            try await Task.sleep(for: .milliseconds(20))
        }
        // The state has it: from then on it goes by the state, also when that is changed elsewhere.
        try show(st, ["chitchat": false])
        XCTAssertFalse(e.on("chitchat", CloneSettings(st).chitchat))
        try await wait("let go") { e.here["chitchat"] == nil }
        XCTAssertTrue(e.on("chitchat", true), "changed elsewhere")
    }

    /// A state that never says the same (changed elsewhere at once) is not waited for for ever.
    func testWhatWasSetIsLetGoInTheEnd() async throws {
        let core = try FakeCore { _ in ["ok": true] }
        let e = CloneEdit(try store(core.path))
        (e.least, e.most) = (.milliseconds(20), .milliseconds(200))
        _ = e.value("build_per_visitor", 3)
        e.set("build_per_visitor", ["build_per_visitor": 5], shown: 5)
        XCTAssertEqual(e.value("build_per_visitor", 3), 5)
        try await wait("let go") { e.here.isEmpty }
        XCTAssertEqual(e.value("build_per_visitor", 10), 10)
    }

    func testTheListOfFilesGoesWholeAndOneAfterTheOther() async throws {
        let core = try FakeCore { _ in ["ok": true] }
        let st = try store(core.path, ["materials": [["path": "/a.md", "name": "a.md", "can_send": false], ["path": "https://x.example/", "name": "x", "can_send": true, "fetched_at": "2026-12-10T00:00:00Z"]]])
        let shelf = CloneShelf(CloneFlow(st), type: "clone.settings.set")
        let files = CloneState(st).files
        XCTAssertEqual(files.map(\.page), [false, true])
        XCTAssertNotNil(files[1].fetched)
        var read = false
        shelf.let_(files[0], go: true)
        shelf.add(page: "shop.example/price") { read = true }
        // Other news meanwhile, the list in it as it was: what was just added is not taken off again.
        try show(st, ["materials": [["path": "/a.md", "name": "a.md", "can_send": false], ["path": "https://x.example/", "name": "x", "can_send": true]], "today": ["msgs": 99, "builds": 0]])
        shelf.again(files[1])
        XCTAssertTrue(shelf.sends(files[0]))
        XCTAssertEqual(shelf.reading, ["https://shop.example/price"])
        try await wait("all three") { core.asked.count == 3 && shelf.reading.isEmpty && shelf.again == nil }
        XCTAssertTrue(read)
        let lists = core.asked.compactMap { $0["materials"] as? [[String: Any]] }
        XCTAssertEqual(lists.map(\.count), [2, 3, 3])
        XCTAssertEqual(lists[0][0]["can_send"] as? Bool, true)
        XCTAssertEqual(lists[1][0]["can_send"] as? Bool, true, "what was turned on just before is not turned off again")
        XCTAssertEqual(lists[1][2]["path"] as? String, "https://shop.example/price")
        XCTAssertEqual(lists[1][2]["can_send"] as? Bool, false, "never sent on until he says so")
        XCTAssertEqual(lists[2][1]["again"] as? Bool, true)
        XCTAssertNil(lists[2][0]["again"])
    }

    /// Several dropped at once: the good ones get there, those that did not are named with why, and what comes after that goes
    /// well does not wipe it; a “Can be sent” turned meanwhile is not turned back by another's failure.
    func testADropSaysWhichWereNotTaken() async throws {
        let core = try FakeCore { a in
            let list = a["materials"] as? [[String: Any]] ?? [], last = list.last?["path"] as? String ?? ""
            if last.hasSuffix("/proj") { return ["ok": false, "error": "project_folder", "field": "materials"] }
            if last.hasSuffix(".env") { return ["ok": false, "error": "bad_request", "field": "materials"] }
            return ["ok": true, "materials": list]
        }
        let st = try store(core.path, ["materials": [["path": "/a.md", "name": "a.md", "can_send": false]]])
        let shelf = CloneShelf(CloneFlow(st), type: "clone.settings.set"), a = CloneState(st).files[0]
        shelf.add([URL(fileURLWithPath: "/x/proj"), URL(fileURLWithPath: "/x/b.md"), URL(fileURLWithPath: "/x/.env"), URL(fileURLWithPath: "/x/c.md")])
        shelf.let_(a, go: true)
        XCTAssertEqual(shelf.reading, ["proj", "b.md", ".env", "c.md"])
        try await wait("all of them") { core.asked.count == 5 && shelf.reading.isEmpty && shelf.problem != nil }
        try await Task.sleep(for: .milliseconds(100))
        let said = try XCTUnwrap(shelf.problem)
        XCTAssertTrue(said.contains(L("clone.fileNot %@ %@", "proj", L("clone.err.project"))), said)
        XCTAssertTrue(said.contains(L("clone.fileNot %@ %@", ".env", L("clone.err.secretFile"))), said)
        XCTAssertTrue(said.hasPrefix(L("clone.filesNot %lld", 2)) && !said.contains("b.md"), said)
        XCTAssertTrue(shelf.sends(a), "turned on meanwhile, and stays so")
        let kept = try XCTUnwrap(core.asked.last?["materials"] as? [[String: Any]])
        XCTAssertEqual(kept.map { $0["path"] as? String }, ["/a.md", "/x/b.md", "/x/c.md"])
        XCTAssertEqual(kept[0]["can_send"] as? Bool, true)
    }

    func testATurnThatIsRefusedGoesBackAlone() async throws {
        let core = try FakeCore { a in
            let list = a["materials"] as? [[String: Any]] ?? []
            return list.first?["can_send"] as? Bool == true ? ["ok": false, "error": "store"] : ["ok": true, "materials": list]
        }
        let st = try store(core.path, ["materials": [["path": "/a.md", "name": "a.md", "can_send": false], ["path": "/b.md", "name": "b.md", "can_send": false]]])
        let shelf = CloneShelf(CloneFlow(st), type: "clone.settings.set"), f = CloneState(st).files
        shelf.let_(f[0], go: true)
        try await wait("refused") { shelf.problem != nil }
        XCTAssertFalse(shelf.sends(f[0]))
        shelf.let_(f[1], go: true)
        try await wait("taken") { core.asked.count == 2 }
        XCTAssertTrue(shelf.sends(f[1]))
    }

    func testAPageThatDidNotComeSaysWhy() async throws {
        let core = try FakeCore { _ in ["ok": false, "error": "page_empty", "field": "materials", "card_text": "…"] }
        let shelf = CloneShelf(CloneFlow(try store(core.path)), type: "clone.setup.set")
        shelf.add(page: "x.example") { XCTFail("not read") }
        try await wait("why") { shelf.problem != nil }
        XCTAssertEqual(shelf.problem, L("clone.err.pageEmpty"))
        XCTAssertTrue(shelf.reading.isEmpty)
        shelf.add(page: "not an address") { XCTFail("not read") }
        XCTAssertEqual(shelf.problem, L("clone.err.address"))
        XCTAssertEqual(core.asked.count, 1, "the second was not even asked for")
    }

    // ------------------------------------------------------------------ the words

    /// As the server counts: an emoji is two. Cut, no letter is halved.
    func testALineIsCountedAsTheServerDoes() {
        let a = String(repeating: "字", count: 59)  // zh-ok: Chinese UI text
        XCTAssertFalse(CloneText.fits(a + "😀", 60))
        XCTAssertEqual(CloneText.cut(a + "😀", 60), a)
        XCTAssertEqual(CloneText.cut(a + "字字", 60), a + "字")  // zh-ok: Chinese UI text
        XCTAssertEqual(CloneText.oneLine(" 做小程序\t的，\r\n 周末\u{2028}爬山 "), "做小程序 的， 周末 爬山")  // zh-ok: Chinese UI text
    }

    /// Proposed only as it would be kept: too long as written here, the next one is.
    func testTheLineProposedFits() throws {
        let long = String(repeating: "长", count: 61)  // zh-ok: Chinese UI text
        let idea = { (t: String) -> [String: Any] in ["text": t, "key": "", "args": [Any]()] }
        XCTAssertEqual(CloneSettings(try store("/nowhere", ["one_liner_ideas": [idea(long), idea("帮小店做网站。")]])).idea, "帮小店做网站")  // zh-ok: Chinese UI text
        XCTAssertNil(CloneSettings(try store("/nowhere", ["one_liner_ideas": [idea(long)]])).idea)
    }

    func testTheQuizsOwnQuestionIsInThisLanguage() {
        let q = CloneQuiz(.obj(["quiz_id": .str("q"), "text": .str("下面三句，哪句是假的？"), "text_key": .str("quiz.which")]))  // zh-ok: Chinese UI text
        XCTAssertEqual(q.text, L("cset.quizAsk"))
        XCTAssertEqual(CloneQuiz(.obj(["text": .str("我最常去的山是哪座？")])).text, "我最常去的山是哪座？")  // zh-ok: Chinese UI text
    }

    func testAnotherComputersAnswerIsNotALostConnection() {
        XCTAssertEqual(CloneReply(["ok": false, "error": "not_home"]).text, L("cset.err.notHome"))
        XCTAssertNotEqual(L("cset.err.notHome"), L("clone.err.offline"))
    }

    /// The core has another language than this Mac: told once, not at every state.
    func testTheCoreIsToldTheLanguageOnce() async throws {
        let core = try FakeCore { _ in ["ok": true] }
        let mine = AppLanguage.match(Bundle.main.preferredLocalizations), other = mine == "ja" ? "ko" : "ja"
        let st = try store(core.path, ["lang": other])
        try await wait("told") { core.asked.count == 1 }
        XCTAssertEqual(core.asked[0]["type"] as? String, "clone.settings.set")
        XCTAssertEqual(core.asked[0]["lang"] as? String, mine)
        XCTAssertEqual(core.asked[0].count, 2, "nothing else is changed by it")
        try show(st, ["lang": other, "chitchat": false])
        try await Task.sleep(for: .milliseconds(200))
        XCTAssertEqual(core.asked.count, 1)
        // It has it; then another one again (a newer core asked anew): told again.
        try show(st, ["lang": mine == "zh-Hans" ? "zh-CN" : mine])
        try show(st, ["lang": other])
        try await wait("told again") { core.asked.count == 2 }
    }

    /// Rules go as the core takes them: a name and what it says, nothing more.
    func testTheRulesAreRead() throws {
        let sample = try XCTUnwrap(try sample("clone.settings.set.rules")["rules"] as? [[String: Any]])
        let r = try XCTUnwrap(CloneSettings(try store("/nowhere", ["rules": sample])).rules)
        XCTAssertEqual(r, [.init(name: "Sign-up", text: "Ask for the name, the number of people and the day."), .init(name: "Venue booking", text: "Ask which day, from what time to what time, and how many people; not available on Mondays.")])
        XCTAssertEqual(CloneReply(["ok": false, "error": "bad_request", "field": "rules"]).text, L("cset.err.rules"))
    }

    func testAddressesAsTyped() {
        XCTAssertEqual(CloneShelf.address(" example.com/a "), "https://example.com/a")
        XCTAssertEqual(CloneShelf.address("https://example.com"), "https://example.com")
        for no in ["", "hello", "http://example.com", "ftp://example.com", "two words.com", "file:///etc/hosts"] { XCTAssertNil(CloneShelf.address(no), no) }
    }

    func testOnlyWhatTheCloneDidIsInItsLog() {
        let items = [("clone", 0), ("say", 0), ("clone", 0), ("clone", -86_400)].enumerated().map { i, x in
            LogItem(id: i, at: Date(timeIntervalSinceNow: Double(x.1)), kind: x.0, device: "pc", taskId: nil, taskName: nil, text: "t\(i)")
        }
        XCTAssertEqual(CloneLogList.days(items).map { $0.1.map(\.id) }, [[0, 2], [3]])
    }

    // ------------------------------------------------------------------ the pictures of what it makes

    private func job(_ html: String, most: Int = 400_000) throws -> SnapshotJob {
        try XCTUnwrap(SnapshotJob(["event": "snapshot.render", "request_id": "sr_1", "html": html, "width": 720, "max_bytes": most]))
    }
    /// The colour at a point of a picture.
    private func colour(_ d: Data, _ x: Double, _ y: Double) throws -> NSColor {
        let r = try XCTUnwrap(NSBitmapImageRep(data: d))
        return try XCTUnwrap(r.colorAt(x: Int(x * Double(r.pixelsWide)), y: Int(y * Double(r.pixelsHigh)))?.usingColorSpace(.sRGB))
    }

    func testTheSampleIsAJob() throws {
        let j = try XCTUnwrap(SnapshotJob(try sample("snapshot.render")))
        XCTAssertEqual([j.width, j.id == "sr_1" ? 1 : 0], [720, 1])
        XCTAssertNil(SnapshotJob([:]), "nothing to draw")
        XCTAssertNil(SnapshotJob(["event": "snapshot.render", "request_id": ""]))
    }

    func testAPageIsDrawnWithoutItsScripts() async throws {
        let r = SnapshotRenderer(client: CoreClient(socketPath: "/nowhere", version: "0"))
        let html = "<!doctype html><style>body{margin:0;background:#00ff00}div{height:800px}</style><div></div><script>document.body.style.background='#ff0000'</script><noscript><p>x</p></noscript>"
        let drawn = await r.draw(try job(html)), d = try XCTUnwrap(drawn)
        XCTAssertEqual(Array(d.prefix(2)), [0xFF, 0xD8], "a JPEG")
        XCTAssertEqual(NSBitmapImageRep(data: d)?.pixelsWide, 720)
        let c = try colour(d, 0.5, 0.3)
        XCTAssertGreaterThan(c.greenComponent, 0.9, "\(c)")
        XCTAssertLessThan(c.redComponent, 0.5, "the script did not run")
    }

    /// Whatever it tries to load or to go to, nothing is asked of anyone.
    func testAPageLoadsNothingAndGoesNowhere() async throws {
        // A server of our own on this computer, only to hear whether anyone comes.
        let heard = try Ear()
        let u = "http://127.0.0.1:\(heard.port)"
        let html = """
        <!doctype html><meta http-equiv="refresh" content="0;url=\(u)/refresh"><link rel="stylesheet" href="\(u)/css"><link rel="preload" as="image" href="\(u)/pre"><link rel="icon" href="\(u)/icon">
        <style>@import url(\(u)/import);@font-face{font-family:x;src:url(\(u)/font)}body{margin:0;background:#00ff00 url(\(u)/bg);font-family:x}</style>
        <p>hi</p><img src="\(u)/img"><iframe src="\(u)/frame"></iframe><video src="\(u)/video" autoplay></video><object data="\(u)/object"></object><embed src="\(u)/embed"><script src="\(u)/js"></script>
        """
        let r = SnapshotRenderer(client: CoreClient(socketPath: "/nowhere", version: "0"))
        let drawn = await r.draw(try job(html)), d = try XCTUnwrap(drawn)
        XCTAssertGreaterThan(try colour(d, 0.9, 0.9).greenComponent, 0.9)
        try await Task.sleep(for: .milliseconds(800))
        XCTAssertEqual(heard.count, 0)
    }

    func testAPictureIsKeptSmall() async throws {
        // As busy as a page can be: every point another colour.
        let i = NSImage(size: NSSize(width: 1440, height: 2000), flipped: false) { r in
            for y in stride(from: 0, to: Int(r.height), by: 8) { for x in stride(from: 0, to: Int(r.width), by: 8) { NSColor(hue: Double((x * 7 + y * 13) % 97) / 97, saturation: 1, brightness: Double((x * y) % 11) / 11, alpha: 1).setFill(); NSRect(x: x, y: y, width: 8, height: 8).fill() } }
            return true
        }
        let d = try XCTUnwrap(SnapshotRenderer.jpeg(i, width: 720, most: 60_000))
        XCTAssertLessThanOrEqual(d.count, 60_000)
        XCTAssertNil(SnapshotRenderer.jpeg(i, width: 720, most: 100), "too small for anything")
    }

    func testThePolicyComesAfterTheDoctype() {
        XCTAssertTrue(SnapshotRenderer.withPolicy("\n<!DOCTYPE html><p>").hasPrefix("\n<!DOCTYPE html><meta http-equiv"))
        XCTAssertTrue(SnapshotRenderer.withPolicy("<p>").hasPrefix("<meta http-equiv"))
    }

    /// Asked by the core, drawn, handed back; then waiting again.
    func testTheWholeWayRound() async throws {
        let n = Counter()
        let core = try FakeCore { a in
            if a["type"] != nil { return ["ok": true] }
            // Asked for work (a GET, no body): the first time there is some.
            return n.next() == 1 ? ["event": "snapshot.render", "request_id": "sr_7", "html": "<!doctype html><body style='background:#0f0'>", "width": 720, "javascript": false, "max_bytes": 400_000] : [:]
        }
        let r = SnapshotRenderer(client: CoreClient(socketPath: core.path, version: "0"))
        r.start()
        defer { r.stop() }
        try await wait("a picture") { core.asked.contains { $0["type"] as? String == "snapshot.done" } }
        let done = try XCTUnwrap(core.asked.first { $0["type"] as? String == "snapshot.done" })
        XCTAssertEqual(done["request_id"] as? String, "sr_7")
        XCTAssertNotNil(Data(base64Encoded: try XCTUnwrap(done["jpeg_b64"] as? String)).flatMap(NSImage.init(data:)))
    }
}

private final class Counter: @unchecked Sendable {
    private let lock = NSLock()
    private var n = 0
    func next() -> Int { lock.withLock { n += 1; return n } }
}

/// Counts who comes to a port of this computer.
private final class Ear: @unchecked Sendable {
    let port: UInt16
    private let fd: Int32
    private let lock = NSLock()
    private var n = 0
    var count: Int { lock.withLock { n } }
    init() throws {
        let fd = socket(AF_INET, SOCK_STREAM, 0)
        self.fd = fd
        var a = sockaddr_in()
        a.sin_family = sa_family_t(AF_INET)
        a.sin_addr.s_addr = inet_addr("127.0.0.1")
        let ok = withUnsafePointer(to: &a) { $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { bind(fd, $0, socklen_t(MemoryLayout<sockaddr_in>.size)) } }
        guard ok == 0, listen(fd, 16) == 0 else { throw CocoaError(.fileWriteUnknown) }
        var len = socklen_t(MemoryLayout<sockaddr_in>.size)
        _ = withUnsafeMutablePointer(to: &a) { $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { getsockname(fd, $0, &len) } }
        port = UInt16(bigEndian: a.sin_port)
        Thread.detachNewThread { [self] in while true { let c = accept(fd, nil, nil); if c < 0 { return }; lock.withLock { n += 1 }; close(c) } }
    }
    deinit { close(fd) }
}
