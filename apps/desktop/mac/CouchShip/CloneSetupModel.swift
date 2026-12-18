// Waking the clone: what the page reads from the state (`clone.setup`) and what it hands back.
// The core decides every question and the order; here it is only typed, its own sentences put into
// the app's language, and the answers sent with the question they are for.

import AppKit
import Foundation
import Observation
import SwiftUI

/// A word of the core's or of the person's: with a `key` it is one of ours and is said in the app's language.
struct CloneWord: Equatable {
    let text: String
    let key: String

    init(_ j: JSON) {
        text = j["text"].string ?? ""
        key = j["key"].string ?? ""
    }
    var shown: String { CloneWords.say(key, text) }
}

/// The sentences the core wrote itself (docs/protocol/clone-setup-words.zh-CN.json), by name, in the app's language.
enum CloneWords {
    /// `text` as it came when it has no name, or one this app does not know (a newer core).
    static func say(_ key: String?, _ text: String, _ args: [CloneWord] = []) -> String {
        guard let key, !key.isEmpty else { return text }
        let name = "cw." + key, found = L(name)
        guard found != name else { return text }
        var words = args.map(\.shown)
        // Whole sentences put into one: their own full stops go, and only the first keeps its capital.
        if key.hasPrefix("insight.") {
            words = words.enumerated().map { i, w in
                let w = w.trimmingCharacters(in: CharacterSet(charactersIn: "。.！!"))
                return i == 0 ? w : w.prefix(1).lowercased() + w.dropFirst()
            }
        }
        // “easygoing”, not “a bit easygoing”.
        if key == "line.tone" { words = words.map { $0.hasSuffix("一点") ? String($0.dropLast(2)) : $0 } }  // zh-ok: strips a Chinese suffix
        return fill(found, words)
    }

    /// `{0}` `{1}` filled in; with only `{0}` all the words go there, one after the other.
    static func fill(_ s: String, _ words: [String]) -> String {
        guard s.contains("{0}") else { return s }
        if s.contains("{1}") {
            return s.replacingOccurrences(of: "{0}", with: words.first ?? "")
                .replacingOccurrences(of: "{1}", with: words.dropFirst().first ?? "")
        }
        return s.replacingOccurrences(of: "{0}", with: list(words))
    }

    /// “cooking, travel”; with a “, ” inside one of them “; ” goes between them.
    static func list(_ words: [String]) -> String {
        words.joined(separator: L(words.contains { $0.contains { "、，,".contains($0) } } ? "clone.listSepWide" : "clone.listSep"))
    }

    /// A Chinese sentence over two lines is cut after the comma nearest its middle, not inside a word.
    static func balanced(_ s: String, line: Int) -> String {
        let c = Array(s)
        guard c.count > line, c.count <= line * 2, c.contains(where: { $0.unicodeScalars.allSatisfy { (0x4E00...0x9FFF).contains($0.value) } }) else { return Fmt.noOrphan(s) }
        let cuts = c.indices.filter { "，；。！？".contains(c[$0]) && $0 + 1 <= line && c.count - $0 - 1 <= line && $0 + 1 < c.count }
        guard let at = cuts.min(by: { abs($0 - c.count / 2) < abs($1 - c.count / 2) }) else { return Fmt.noOrphan(s) }
        return String(c[...at]) + "\n" + String(c[(at + 1)...])
    }

    static func args(_ j: JSON) -> [CloneWord] { j.array.map(CloneWord.init) }

    /// What can be talked about: ours by their id, one of the person's own as it is.
    static func topic(_ id: String, _ label: String) -> String {
        let name = "clone.topic." + id, found = L(name)
        return found == name ? label : found
    }
}

/// One card of a question.
struct CloneOption: Equatable, Identifiable {
    let id: Int
    let title: String
    let sub: String

    init(_ id: Int, _ j: JSON) {
        self.id = id
        let args = CloneWords.args(j["args"])
        title = CloneWords.say(j["title_key"].string, j["title"].string ?? "", args)
        sub = CloneWords.say(j["sub_key"].string, j["sub"].string ?? "", args)
    }
}

struct CloneQuestion: Equatable {
    /// Nil while the next one is being thought of.
    let id: String?
    let kind: String
    let above: String?
    let title: String
    let sub: String
    let tag: String
    let many: Bool
    let options: [CloneOption]
    let picked: [Int]
    /// What was picked before, when gone back to; nil: not answered yet.
    let chosen: [Int]?
    let wrote: String
    let canSkip: Bool
    let canWrite: Bool
    let canReroll: Bool
    let keepQuiet: Bool
    let projects: String

    init(_ j: JSON) {
        id = j["id"].string
        kind = j["kind"].string ?? ""
        above = Self.above(j["above"])
        let args = CloneWords.args(j["args"])
        title = CloneWords.say(j["title_key"].string, j["title"].string ?? "", args)
        sub = CloneWords.say(j["sub_key"].string, j["sub"].string ?? "", args)
        tag = j["tag"].string ?? ""
        many = j["pick"].string == "many"
        options = j["options"].array.enumerated().map { CloneOption($0.offset, $0.element) }
        picked = j["picked"].array.compactMap(\.int)
        chosen = j["chosen"].isNull ? nil : j["chosen"].array.compactMap(\.int)
        wrote = j["wrote"].string ?? ""
        canSkip = j["can_skip"].bool ?? false
        canWrite = j["can_write"].bool ?? false
        canReroll = j["can_reroll"].bool ?? false
        keepQuiet = j["keep_quiet"].bool ?? true
        projects = j["projects"].string ?? ""
    }

    /// What it says to the answer before, over the question.
    static func above(_ j: JSON) -> String? {
        let words = CloneWords.args(j["words"]).map(\.shown).filter { !$0.isEmpty }
        let said = words.isEmpty ? (j["text"].string ?? "") : CloneWords.list(words)
        switch j["kind"].string {
        case "noted": return said.isEmpty ? L("clone.notedOnly") : L("clone.noted %@", said)
        case "chose": return said.isEmpty ? L("clone.notedOnly") : L("clone.chose %@", said)
        case "daily_done": return L("clone.dailyDone")
        case "lets_work": return L("clone.letsWork")
        case "job": return L("clone.job %@", said)
        default: return nil
        }
    }
}

/// A sentence of “This is you, as I know you”.
struct CloneLine: Equatable, Identifiable {
    let id: String
    let section: String
    let text: String
    let edited: Bool
    let others: [String]

    init(_ section: String, _ j: JSON) {
        self.section = section
        id = j["line_id"].string ?? ""
        text = CloneWords.say(j["key"].string, j["text"].string ?? "", CloneWords.args(j["args"]))
        edited = j["edited"].bool ?? false
        others = j["others"].array.compactMap(\.string)
    }
}

struct CloneAbout: Equatable {
    struct Set: Equatable, Identifiable {
        let field: String
        let text: String
        /// The words in it, to be changed one by one.
        let words: [String]
        var id: String { field }
    }
    let gender: String?
    let age: String?
    let daily: [CloneLine]
    let voice: [CloneLine]
    let example: (q: String, a: String)?
    let work: (lines: [CloneLine], sets: [Set])?

    static func == (a: CloneAbout, b: CloneAbout) -> Bool {
        a.gender == b.gender && a.age == b.age && a.daily == b.daily && a.voice == b.voice
            && a.example?.q == b.example?.q && a.example?.a == b.example?.a
            && a.work?.lines == b.work?.lines && a.work?.sets == b.work?.sets
    }

    init(_ j: JSON) {
        gender = j["gender"].string.map { CloneWords.say(j["gender_key"].string, $0) }
        age = j["age"].string.map { CloneWords.say(j["age_key"].string, $0) }
        daily = j["daily"].array.map { CloneLine("daily", $0) }
        voice = j["voice"].array.map { CloneLine("voice", $0) }
        let e = j["example"]
        example = e.isNull ? nil : (CloneWords.say(e["q_key"].string, e["q"].string ?? ""), CloneWords.say(e["a_key"].string, e["a"].string ?? ""))
        let w = j["work"]
        work = w.isNull ? nil : (w["lines"].array.map { CloneLine("work", $0) }, w["sets"].array.map { s in
            let args = CloneWords.args(s["args"])
            // Sending files and quoting go by their own settings, not by these words.
            let own = args.filter { !["does.send_materials", "does.quote"].contains($0.key) }
            return Set(field: s["field"].string ?? "", text: CloneWords.say(s["key"].string, s["text"].string ?? "", args), words: own.map(\.shown))
        })
    }
}

struct CloneTopic: Equatable, Identifiable {
    let id: String
    let label: String
    let on: Bool
    let sensitive: Bool
}

struct CloneFile: Equatable, Identifiable {
    let path: String
    let name: String
    let canSend: Bool
    let readable: Bool
    let note: String?
    /// A web page, and when it was read; nil for a file.
    let fetched: Date?
    /// Which kinds of things it is about, as he said; and that he has not said yet.
    let topics: [String]
    let asks: Bool
    var page: Bool { path.hasPrefix("https://") }
    var id: String { path }

    init(_ j: JSON) {
        path = j["path"].string ?? ""
        name = j["name"].string ?? (path as NSString).lastPathComponent
        canSend = j["can_send"].bool ?? false
        readable = j["readable"].bool ?? true
        note = j["note"].string.map(Self.say)
        fetched = ISO.date(j["fetched_at"].string)
        topics = j["topics"].array.compactMap(\.string)
        asks = j["ask_topics"].bool ?? false
    }

    /// The core's few notes about a file, in the app's language.
    static func say(_ note: String) -> String {
        switch note {
        case "这是整个项目，挑里面的几个文件吧": L("clone.err.project")  // zh-ok: core sends this text
        case "这种文件我读不出字，只能整份发": L("clone.note.unread")  // zh-ok: core sends this text
        case "东西太多，只收了前面的": L("clone.note.tooMuch")  // zh-ok: core sends this text
        case "找不到这个文件了": L("clone.err.noFile")  // zh-ok: core sends this text
        default: note
        }
    }
}

/// My clone as the state has it.
struct CloneState: Equatable {
    /// Contacts are there: a phone is connected and signed in.
    let there: Bool
    let owner: String
    let hasFace: Bool
    let online: Bool
    /// Awake on another computer of mine: waking it is nothing to offer here.
    let elsewhere: Bool
    let stage: String
    let screen: String?
    let here: String
    let color: Double
    let thinking: Bool
    /// Why it can't think now, said; nil when it can.
    let trouble: String?
    let without: [String]
    let leftOut: [String]
    let canBack: Bool
    let canNext: Bool
    let question: CloneQuestion?
    let about: CloneAbout?
    let ideas: [String]
    let looking: Bool
    /// The server gives IDs: the address is the ID, got on the phone, not here (`id_on_phone`).
    let idOnPhone: Bool
    /// The ID named here and asked of my phone: which, and the phone's answer.
    let idAsk: (name: String, answer: String?)?
    /// “People need your OK to chat”.
    let approval: Bool
    /// “Make it more like you” ended a few: “Got it. It’s a little more like you now”.
    let moreDone: Bool
    /// No phone of mine reaches this computer now: the screen waiting for the phone says so.
    let phonesAway: Bool
    let poster: (name: String, address: String, url: String)?
    let topics: [CloneTopic]
    let noGo: [String]
    let name: String
    let hideGender: Bool
    let hideAge: Bool
    let files: [CloneFile]
    let hasPrices: Bool
    let pricing: String

    static func == (a: CloneState, b: CloneState) -> Bool { a.raw == b.raw }
    private let raw: StateStore.ClonePart

    @MainActor init(_ store: StateStore) { self.init(store.clone) }

    init(_ p: StateStore.ClonePart) {
        raw = p
        let c = p.clone, s = c["setup"]
        there = !c.isNull
        owner = p.profile["name"].string ?? ""
        hasFace = p.profile["has_avatar"].bool ?? false
        online = c["online"].bool ?? false
        elsewhere = c["awakened"].bool == true && c["home_here"].bool == false
        stage = s["stage"].string ?? "asleep"
        screen = s["screen"].string
        here = s["here"].string ?? ""
        color = max(0, min(1, s["color"].double ?? 0))
        thinking = s["thinking"].bool ?? false
        moreDone = s["more_done"].bool ?? false
        phonesAway = c["phones_away"].bool ?? false
        trouble = s["trouble"].isNull ? nil : Self.trouble(s["trouble"])
        without = s["without"].array.compactMap(\.string)
        leftOut = s["left_out"].array.compactMap(\.string)
        canBack = s["can_back"].bool ?? false
        canNext = s["can_next"].bool ?? false
        question = s["question"].isNull ? nil : CloneQuestion(s["question"])
        about = s["page"].isNull ? nil : CloneAbout(s["page"])
        ideas = s["address"]["ideas"].array.compactMap(\.string)
        looking = s["address"]["looking"].bool ?? false
        idOnPhone = s["id_on_phone"].bool ?? s["address"]["id_on_phone"].bool ?? false
        let asked = s["address"]["asked"]
        idAsk = asked.isNull ? nil : (asked["name"].string ?? "", asked["answer"].string)
        approval = c["approval_required"].bool ?? true
        let o = s["poster"]
        poster = o.isNull ? nil : (o["name"].string ?? "", o["address"].string ?? "", o["url"].string ?? "")
        topics = c["topics"].array.map { t in
            let id = t["topic_id"].string ?? ""
            return CloneTopic(id: id, label: CloneWords.topic(id, t["label"].string ?? ""), on: t["on"].bool ?? false, sensitive: t["sensitive"].bool ?? false)
        }
        noGo = c["no_go"].array.compactMap(\.string)
        name = c["name"].string ?? ""
        hideGender = c["hide_gender"].bool ?? false
        hideAge = c["hide_age"].bool ?? false
        files = c["materials"].array.map(CloneFile.init)
        hasPrices = !c["prices"].array.isEmpty
        pricing = c["pricing"].string ?? "each_time"
    }

    var awake: Bool { stage == "awake" }

    private static func trouble(_ j: JSON) -> String {
        let why: String
        switch j["why"].string {
        case "offline": why = L("clone.why.offline")
        case "quota":
            let at = ISO.date(j["resets_at"].string).map(Self.clock)
            why = at.map { L("clone.why.quotaAt %@", $0) } ?? L("clone.why.quota")
        case "no_claude": why = L("clone.why.noClaude")
        default: why = L("clone.why.failed")
        }
        return L("clone.trouble %@", why)
    }

    private static func clock(_ d: Date) -> String {
        Calendar.current.isDateInToday(d) ? Fmt.time.string(from: d) : Fmt.dayTime(d)
    }

    /// “You didn't say anything about work…” for what he never said and it goes without.
    var withoutText: String? {
        guard !without.isEmpty else { return nil }
        return [without.contains("work") ? L("clone.withoutWork") : nil,
                without.contains { $0 != "work" } ? L("clone.withoutMore") : nil].compactMap { $0 }.joined(separator: "\n")
    }
}

/// What the core said to an action.
struct CloneReply {
    var ok = false
    var error: String?
    var result: String?
    var what: [String] = []
    /// Which setting was not taken.
    var field: String?
    /// All of the answer.
    var whole: [String: Any] = [:]

    init(_ r: [String: Any]?) {
        guard let r else { error = "unreachable"; return }
        ok = r["ok"] as? Bool ?? false
        error = r["error"] as? String
        result = r["result"] as? String
        what = r["what"] as? [String] ?? []
        field = r["field"] as? String
        whole = r
    }

    /// Tapped twice, or the screen moved on meanwhile: the new state says it all.
    var stale: Bool { ["gone", "not_now"].contains(error ?? "") }

    /// For the person; nil when there is nothing to say.
    var text: String? {
        guard !ok, !stale else { return nil }
        switch error {
        case "sensitive": return Self.leftOut(what)
        case "not_readable": return L("clone.err.notReadable")
        case "project_folder": return L("clone.err.project")
        case "no_file": return L("clone.err.noFile")
        case "offline": return L("clone.err.offline")
        case "too_fast": return L("clone.err.tooFast")
        case "terms": return L("clone.err.terms")
        case "bad_address": return L("clone.err.address")
        case "secret_address": return L("clone.err.addressSecret")
        case "no_page": return L("clone.err.noPage")
        case "page_too_big": return L("clone.err.pageBig")
        case "page_empty": return L("clone.err.pageEmpty")
        case "quota": return L("cset.err.quota")
        case "nobody": return L("cset.err.nobody")
        case "not_awake": return L("cset.err.offline")
        case "bad_request" where field == "materials": return L("clone.err.secretFile")
        case "bad_request" where field == "text": return L("cset.err.secretText")
        case "bad_request" where field == "rules": return L("cset.err.rules")
        case "bad_request": return L("clone.err.tooLong")
        case "not_home": return L("cset.err.notHome")
        case "no_people": return L("clone.err.notHere")
        case "too_many": return L("cset.quizFull")
        case "unreachable": return L("clone.err.unreachable")
        // The server gives IDs: the address comes from the phone.
        case "use_phone": return L("clone.err.usePhone")
        default: return L("clone.err.failed")
        }
    }

    static func leftOut(_ what: [String]) -> String {
        let known = ["id_number", "card_number", "password", "address"]
        return L("clone.leftOut %@", CloneWords.list((what.isEmpty ? ["password"] : what).map { L("clone.kind." + (known.contains($0) ? $0 : "password")) }))
    }
}

/// Hands the actions over and keeps what is only the page's: that an answer is on its way, what went
/// wrong, the words written and not sent yet.
@MainActor
@Observable
final class CloneFlow {
    @ObservationIgnored let store: StateStore
    /// Where an answer was given, until the state moves on from there.
    private(set) var sentFrom: String?
    /// Long enough on its way for the next screen's shape to show.
    private(set) var moving = false
    var problem: String?
    /// Words written and not handed over, by question; in memory, also while the page is closed.
    @ObservationIgnored static var drafts: [String: String] = [:]

    /// Puts the page away (Esc, the ×).
    @ObservationIgnored var close: () -> Void = {}

    init(_ store: StateStore) { self.store = store }

    var lang: String { AppLanguage.match(Bundle.main.preferredLocalizations) }

    func send(_ type: String, _ more: [String: Any] = [:], timeout: Double = 30) async -> CloneReply {
        var a = more
        a["type"] = type
        let body = try? JSONSerialization.data(withJSONObject: a)
        return CloneReply(try? await store.client.action(json: body ?? Data(), timeout: timeout))
    }

    /// An action that stays on this screen.
    func tell(_ type: String, _ more: [String: Any] = [:]) {
        problem = nil
        Task {
            let r = await send(type, more)
            withAnimation(CloneMotion.move) { problem = r.text }
        }
    }

    /// An action that leaves the screen: what was tapped shows at once, a second tap on its way does
    /// nothing, and the next screen's shape comes before the next screen.
    func leave(_ type: String, _ more: [String: Any] = [:], from here: String, done: @escaping @MainActor () -> Void = {}) {
        guard sentFrom != here else { return }
        problem = nil
        sentFrom = here
        Task {
            let wait = Task {
                try? await Task.sleep(for: .milliseconds(350))
                if !Task.isCancelled, sentFrom == here { withAnimation(CloneMotion.move) { moving = true } }
            }
            let r = await send(type, more)
            if r.ok { done() }
            if !r.ok {
                wait.cancel()
                withAnimation(CloneMotion.move) {
                    sentFrom = nil
                    moving = false
                    problem = r.text
                }
            } else {
                // The same screen again (an answer that led back to it): not stuck.
                try? await Task.sleep(for: .seconds(2))
                if sentFrom == here { arrived() }
            }
        }
    }

    /// Screenshots: an answer on its way.
    func pose() {
        sentFrom = "shown"
        moving = true
    }

    /// The state moved on.
    func arrived() {
        sentFrom = nil
        moving = false
        problem = nil
    }

    func start() { tell("clone.setup.start", ["lang": lang]) }
    func next(_ here: String) { leave("clone.setup.next", ["from": here], from: here) }
    func more(_ here: String) { leave("clone.setup.more", ["from": here], from: here) }
    func back(_ here: String) { leave("clone.setup.back", from: here) }
    func set(_ what: [String: Any]) { tell("clone.setup.set", what) }

    func answer(_ q: CloneQuestion, chose: [Int] = [], text: String = "", file: String? = nil, keepQuiet: Bool? = nil) {
        guard let id = q.id else { return }
        var a: [String: Any] = ["question_id": id]
        if !chose.isEmpty { a["chose"] = chose }
        let words = text.trimmingCharacters(in: .whitespacesAndNewlines)
        if !words.isEmpty { a["text"] = words }
        if let file { a["file"] = file }
        if let keepQuiet { a["keep_quiet"] = keepQuiet }
        leave("clone.setup.answer", ["answer": a], from: id) { Self.drafts[id] = nil }
    }
}

/// My picture (from the core, once) for the page, the card and the row.
@MainActor
@Observable
final class CloneFace {
    static let shared = CloneFace()
    var image: NSImage?
    /// Being chosen, not handed over yet.
    var trying: NSImage?
    @ObservationIgnored private var asked: StateStore.ClonePart?

    func load(_ store: StateStore) {
        let p = StateStore.ClonePart(profile: store.clone.profile)
        guard p != asked else { return }
        asked = p
        guard p.profile["has_avatar"].bool == true else { image = nil; return }
        Task {
            let r = try? await store.client.action(json: Data(#"{"type":"profile.avatar"}"#.utf8))
            if let b = r?["jpeg_b64"] as? String, let d = Data(base64Encoded: b), let i = NSImage(data: d) { image = i } else { asked = nil }
        }
    }
}

/// The way in and out: a window of its own, so the main window and the terminals stay as they are.
@MainActor
enum CloneDoor {
    static func open(_ store: StateStore, _ route: MainRoute) { CloneWindow.shared.open(store, route) }
    /// From Settings once it is awake: “Teach me a little more” (`more`). Opened when the core has that screen; what went wrong comes
    /// back, to be said where it was tapped.
    static func open(_ store: StateStore, _ route: MainRoute, _ what: String) async -> String? {
        let f = CloneFlow(store)
        let r = await f.send("clone.setup.more", ["from": CloneState(store).here])
        guard r.ok else { return r.text ?? L("clone.err.failed") }
        for _ in 0..<30 where CloneState(store).screen == nil { try? await Task.sleep(for: .milliseconds(100)) }
        guard CloneState(store).screen != nil else { return L("clone.err.failed") }
        open(store, route)
        return nil
    }
    /// Only put away: the answers are kept, and it goes on from this very one.
    static func close() { CloneWindow.shared.close() }
    /// “Skip sharing, enter CouchShip”.
    static func done(_ route: MainRoute) {
        close()
        withAnimation(CloneMotion.move) { route.go("decide") }
        CloneWindow.shared.home()
    }
}

/// Waking it, 1000 by 680 as drawn, whatever size the main window is.
@MainActor
@Observable
final class CloneWindow: NSObject, NSWindowDelegate {
    static let shared = CloneWindow()
    static let size = NSSize(width: 1000, height: 680)
    private(set) var isOpen = false
    @ObservationIgnored private(set) var window: NSWindow?
    /// The app's: its Dock icon while this is open, the main window when this is done.
    @ObservationIgnored var shown: () -> Void = {}
    @ObservationIgnored var gone: () -> Void = {}
    @ObservationIgnored var home: () -> Void = {}
    /// Tests: the page goes where they look.
    @ObservationIgnored var instead: ((StateStore, MainRoute) -> Void)?

    static func make(_ store: StateStore, _ route: MainRoute) -> NSWindow {
        let w = NSWindow(contentRect: NSRect(origin: .zero, size: size), styleMask: [.titled, .closable, .miniaturizable, .fullSizeContentView], backing: .buffered, defer: false)
        w.title = L("clone.wakeTitle")
        w.titleVisibility = .hidden
        w.titlebarAppearsTransparent = true
        // The lights 20 from the corner, as drawn: an empty bar this high puts them there.
        w.toolbar = NSToolbar()
        w.toolbarStyle = .unified
        w.titlebarSeparatorStyle = .none
        w.isMovableByWindowBackground = true
        w.isReleasedWhenClosed = false
        w.backgroundColor = NSColor(Color.clonePage)
        // In a plain view: on its own the page asks for the bar's height on top of its own.
        let box = NSView(frame: NSRect(origin: .zero, size: size)), v = NSHostingView(rootView: CloneSetupPage(store: store, route: route))
        v.sizingOptions = []
        v.safeAreaRegions = []
        v.frame = box.bounds
        v.autoresizingMask = [.width, .height]
        box.addSubview(v)
        w.contentView = box
        w.setAccessibilityIdentifier("clone")
        fit(w)
        return w
    }
    /// The whole window is as drawn, the bar over the page. The bar is only put in when the window first shows, and makes it
    /// that much higher: held to its size, and set once more then.
    static func fit(_ w: NSWindow) {
        w.minSize = size
        w.maxSize = size
        let f = w.frame
        w.setFrame(NSRect(x: f.minX, y: f.maxY - size.height, width: size.width, height: size.height), display: true)
    }

    func open(_ store: StateStore, _ route: MainRoute) {
        isOpen = true
        if let instead { return instead(store, route) }
        if window == nil {
            let w = Self.make(store, route)
            w.delegate = self
            // In the middle of the screen he is on.
            if let s = (NSApp.keyWindow ?? NSApp.mainWindow)?.screen ?? NSScreen.main {
                w.setFrameOrigin(NSPoint(x: s.visibleFrame.midX - w.frame.width / 2, y: s.visibleFrame.midY - w.frame.height / 2))
            }
            window = w
        }
        shown()
        window?.makeKeyAndOrderFront(nil)
        if let window { Self.fit(window) }
        NSApp.activate()
    }
    func close() {
        isOpen = false
        window?.close()
    }
    /// On top again, where it was: the app opened anew (its Dock icon, “Main window”) goes on with this, not with the home page over it.
    func front() {
        window?.makeKeyAndOrderFront(nil)
        NSApp.activate()
    }
    func windowWillClose(_ note: Notification) {
        isOpen = false
        CloneFace.shared.trying = nil
        // Made anew the next time: nothing of this one goes on drawing behind.
        window?.delegate = nil
        window = nil
        gone()
    }
}
