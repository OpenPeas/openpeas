// The app that the looks are tuned in (Tune/README.md): only the window being tuned and a panel beside it, on the core that is
// running anyway. Built from a copy of the sources (tune.py), never part of CouchShip itself.

import AppKit
import Observation
import SwiftUI

/// What the sources read while being tuned. A number said in knobs.json is read from here instead of standing there.
enum Tune {
    nonisolated(unsafe) static var values: [String: Double] = [:]
    nonisolated static func v(_ id: String) -> CGFloat { CGFloat(values[id] ?? 0) }
    nonisolated static func hex(_ id: String) -> UInt32 { UInt32(values[id] ?? 0) }
    nonisolated static func rgb(_ id: String) -> Color {
        let v = hex(id)
        return Color(red: Double((v >> 16) & 0xFF) / 255, green: Double((v >> 8) & 0xFF) / 255, blue: Double(v & 0xFF) / 255)
    }
    /// 1 as it is, less: slower, to see it.
    nonisolated(unsafe) static var rate: Double = 1
    nonisolated static func slow(_ a: Animation) -> Animation { rate == 1 ? a : a.speed(rate) }

    /// Read by every `body`: a number dragged or a piece of code changed, and all is drawn again where it is.
    @MainActor static var gen: Int { TuneDesk.shared.gen }
    /// The breath is set going once; started again when one of its numbers changes.
    @MainActor static var breath: Int { TuneDesk.shared.breath }
    @MainActor static var posed: Bool { TuneDesk.shared.sample != nil }

    static let dir = URL(fileURLWithPath: ProcessInfo.processInfo.environment["TUNE_DIR"] ?? "/tmp")
    static let version = ProcessInfo.processInfo.environment["TUNE_VERSION"] ?? "0.0.0"

    /// Everything the windows hand to the core passes here first. nil: let it through.
    @MainActor static func gate(_ body: Data) -> Data? { TuneDesk.shared.gate(body).flatMap { try? JSONSerialization.data(withJSONObject: $0) } }
}

struct TuneKnob: Decodable, Identifiable, Equatable {
    let id: String
    let group: String
    let name: String
    /// On which screens it shows (parts of their names); none: all.
    let on: [String]
    let kind: String
    let min: Double
    let max: Double
    let step: Double
    let value: Double
    let again: Bool
}

struct TuneSample: Identifiable, Equatable {
    let id: String
    let name: String
    let state: Data
    let args: [String]
    static func == (a: Self, b: Self) -> Bool { a.id == b.id }
}

@MainActor
@Observable
final class TuneDesk {
    static let shared = TuneDesk()
    private(set) var gen = 0
    private(set) var breath = 0

    // ---------------------------------------------------------------- whose

    /// nil: my own account, as the core has it now.
    private(set) var sample: TuneSample?
    private(set) var samples: [TuneSample] = []
    /// Nothing done in the window leaves it.
    var lookOnly = true
    private(set) var said = "Connecting to the core…"
    var face = "mine" { didSet { putFace() } }
    var dark = false { didSet { NSApp.appearance = NSAppearance(named: dark ? .darkAqua : .aqua) } }
    var rate: Double = 1 { didSet { Tune.rate = rate; bump(); slowLayers() } }

    @ObservationIgnored let mine = StateStore(client: CoreClient(socketPath: CoreClient.defaultSocket(), version: Tune.version))
    @ObservationIgnored private var shown: StateStore?
    @ObservationIgnored let route = MainRoute()
    @ObservationIgnored private(set) var window: NSWindow?
    @ObservationIgnored private var panel: NSWindow?

    func bump() { gen += 1 }

    func start() {
        loadSamples()
        loadKnobs()
        Seen.shared.main = true
        mine.start()
        let keep = UserDefaults.standard
        let at = ProcessInfo.processInfo.environment["TUNE_AT"] ?? keep.string(forKey: "tune.at") ?? ""
        show(samples.first { $0.id == at }, fresh: true)
        let p = NSPanel(contentRect: NSRect(x: 0, y: 0, width: 330, height: 680), styleMask: [.titled, .resizable, .miniaturizable], backing: .buffered, defer: false)
        p.title = "Tune UI"
        p.isFloatingPanel = false
        p.hidesOnDeactivate = false
        p.becomesKeyOnlyIfNeeded = true
        p.isReleasedWhenClosed = false
        p.contentView = NSHostingView(rootView: TunePanel(desk: self))
        panel = p
        place()
        p.orderFront(nil)
        Task { await watch() }
    }

    private func place() {
        guard let w = window, let p = panel, let s = NSScreen.main?.visibleFrame else { return }
        let all = w.frame.width + 12 + p.frame.width
        let x = max(s.minX, s.midX - all / 2), top = min(s.maxY - 20, s.midY + 340)
        w.setFrameTopLeftPoint(NSPoint(x: x, y: top))
        p.setFrameTopLeftPoint(NSPoint(x: min(x + w.frame.width + 12, s.maxX - p.frame.width), y: top))
    }

    /// Another screen. `fresh`: the window's page made anew, everything on it coming in again; else it changes as it does in use.
    func show(_ s: TuneSample?, fresh: Bool) {
        sample = s
        UserDefaults.standard.set(s?.id ?? "", forKey: "tune.at")
        Arg.override = ["CouchShip"] + (fresh ? s?.args ?? [] : [])
        if fresh { CloneFlow.drafts = [:] }
        let store: StateStore
        if let s {
            store = !fresh && shown != nil && shown !== mine ? shown! : StateStore(client: mine.client)
            store.show(UIState.decode(state(s)))
        } else { store = mine }
        let same = store === shown
        shown = store
        guard fresh || !same || window == nil else { return }
        let made = CloneWindow.make(store, route)
        if let w = window {
            // Only what is in it: the window stays where he put it.
            w.contentView = made.contentView
        } else {
            window = made
            made.styleMask.remove(.closable)
            made.makeKeyAndOrderFront(nil)
        }
        CloneWindow.fit(window!)
        putFace()
        slowLayers()
    }

    /// A made-up screen, with my own name and picture on it.
    private func state(_ s: TuneSample) -> Data {
        guard var o = try? JSONSerialization.jsonObject(with: s.state) as? [String: Any] else { return s.state }
        if let mineName = me?["name"] as? String, !mineName.isEmpty, var p = o["profile"] as? [String: Any] {
            p["name"] = mineName
            o["profile"] = p
        }
        return (try? JSONSerialization.data(withJSONObject: o)) ?? s.state
    }
    private var me: [String: Any]? {
        let p = mine.clone.profile
        return ["name": p["name"].string ?? ""]
    }

    private func putFace() {
        switch face {
        case "none": CloneFace.shared.image = nil
        case "sample": CloneFace.shared.image = NSImage(contentsOf: Tune.dir.appendingPathComponent("face.svg"))
        default:
            // Asked for the way the app does.
            CloneFace.shared.image = nil
            Task {
                let r = try? await mine.client.action(json: Data(#"{"type":"profile.avatar"}"#.utf8))
                if face == "mine", let b = r?["jpeg_b64"] as? String, let d = Data(base64Encoded: b) { CloneFace.shared.image = NSImage(data: d) }
            }
        }
    }

    /// Core Animation's own movements, the breath among them, at the same speed.
    private func slowLayers() {
        DispatchQueue.main.async { [self] in window?.contentView?.layer?.speed = Float(rate) }
    }

    // ---------------------------------------------------------------- going through

    /// The way through, one screen after the other, as they come when every question is answered.
    var path: [TuneSample] { samples.filter { $0.id.range(of: #"^clone-\d\d-"#, options: .regularExpression) != nil && $0.id < "clone-27" } }
    func step(_ by: Int, fresh: Bool = false) {
        guard let s = sample, let i = path.firstIndex(where: { $0.id.prefix(8) == s.id.prefix(8) }), path.indices.contains(i + by) else { return }
        show(path[i + by], fresh: fresh)
    }
    /// How it comes in, once more: from the screen before where there is one.
    func replay() {
        guard let s = sample, let i = path.firstIndex(of: s), i > 0 else { return show(sample, fresh: true) }
        show(path[i - 1], fresh: true)
        Task {
            try? await Task.sleep(for: .seconds(0.9))
            show(s, fresh: false)
        }
    }

    func gate(_ body: Data) -> [String: Any]? {
        let a = (try? JSONSerialization.jsonObject(with: body) as? [String: Any]) ?? [:]
        let type = a["type"] as? String ?? ""
        // Only read: my own picture.
        if type == "profile.avatar" { return nil }
        if sample == nil, !lookOnly { return nil }
        if type == "clone.setup.address.check" { return ["ok": true, "result": "available"] }
        if sample != nil {
            let by = ["clone.setup.answer": 1, "clone.setup.next": 1, "clone.setup.start": 1, "clone.setup.address.claim": 1, "clone.setup.back": -1][type]
            if let by, type != "clone.setup.start" || sample?.id.hasPrefix("clone-01") == true || sample?.id.hasPrefix("clone-38") == true {
                // As long as the core takes about, so what is tapped is seen to be taken.
                Task { try? await Task.sleep(for: .seconds(0.12)); step(by) }
            }
            return ["ok": true]
        }
        if type.hasPrefix("clone.setup."), type != "clone.setup.start" || mineOn == "clone-01" { note("Look only: that click was not sent") }
        return ["ok": true]
    }

    // ---------------------------------------------------------------- numbers

    private(set) var knobs: [TuneKnob] = []
    private(set) var now: [String: Double] = [:]
    func value(_ k: TuneKnob) -> Double { now[k.id] ?? k.value }
    var changed: [TuneKnob] { knobs.filter { abs(value($0) - $0.value) > 0.0001 } }
    func set(_ k: TuneKnob, _ v: Double) {
        now[k.id] = v
        Tune.values[k.id] = v
        hold()
        if k.again { breath += 1 }
        bump()
    }
    /// What is dragged and not kept yet is there again the next time.
    private func hold() {
        UserDefaults.standard.set(Dictionary(uniqueKeysWithValues: changed.map { ($0.id, value($0)) }), forKey: "tune.now")
    }
    /// The made-up screen that is the one my account is on.
    var mineOn: String {
        let c = CloneState(mine)
        switch c.screen {
        case nil: return "clone-01"
        case "hello": return "clone-02"
        case "know": return "clone-22"
        case "page": return "clone-23"
        case "address": return "clone-25"
        case "poster": return "clone-26"
        default:
            let of = ["gender": 3, "age": 4, "either": 5, "scene": 7, "insight": 8, "hobbies": 9, "hobby_more": 10, "tone": 11, "free": 12, "work_fork": 13, "work_what": 14,
                      "work_kind": 15, "serves": 16, "does": 17, "price": 18, "tone_work": 19, "free_work": 20, "pro": 20, "materials": 21]
            return String(format: "clone-%02d", of[c.question?.kind ?? ""] ?? 5)
        }
    }
    var here: [TuneKnob] {
        let id = sample?.id ?? mineOn
        return knobs.filter { k in k.on.isEmpty || k.on.contains { id.hasPrefix("clone-" + $0) } }
    }
    /// Written into the sources by tune.py, which is looking.
    func keep() {
        let picked = Dictionary(uniqueKeysWithValues: changed.map { ($0.id, value($0)) })
        guard !picked.isEmpty, let d = try? JSONSerialization.data(withJSONObject: picked) else { return }
        try? d.write(to: Tune.dir.appendingPathComponent("picked.json"), options: .atomic)
        note("Saving \(picked.count) value(s)…")
    }
    func undo() {
        for k in changed { set(k, k.value) }
    }

    private func loadKnobs() {
        guard let d = try? Data(contentsOf: Tune.dir.appendingPathComponent("knobs.json")), let k = try? JSONDecoder().decode([TuneKnob].self, from: d), k != knobs else { return }
        let old = Dictionary(uniqueKeysWithValues: knobs.map { ($0.id, $0.value) })
        let held = knobs.isEmpty ? UserDefaults.standard.dictionary(forKey: "tune.now") as? [String: Double] ?? [:] : [:]
        knobs = k
        var again = false
        for x in k {
            // What the sources say now; what is being dragged and not kept yet stays.
            if let o = old[x.id], o == x.value, now[x.id] != nil { continue }
            now[x.id] = nil
            if Tune.values[x.id] != x.value { again = again || x.again }
            Tune.values[x.id] = x.value
            if let h = held[x.id] { now[x.id] = h; Tune.values[x.id] = h }
        }
        hold()
        if again { breath += 1 }
        bump()
    }

    private func loadSamples() {
        guard let d = try? Data(contentsOf: Tune.dir.appendingPathComponent("samples.json")), let a = try? JSONSerialization.jsonObject(with: d) as? [[String: Any]] else { return }
        samples = a.compactMap { o in
            guard let id = o["id"] as? String, let s = o["state"], let j = try? JSONSerialization.data(withJSONObject: s) else { return nil }
            return TuneSample(id: id, name: o["name"] as? String ?? id, state: j, args: o["args"] as? [String] ?? [])
        }
    }

    // ---------------------------------------------------------------- code changed

    private(set) var bad = false
    @ObservationIgnored private var told = ""
    @ObservationIgnored private var taken = Set<String>()
    func note(_ t: String, bad: Bool = false) {
        said = t
        self.bad = bad
    }

    private func watch() async {
        while true {
            try? await Task.sleep(for: .milliseconds(200))
            let f = Tune.dir.appendingPathComponent("said.json")
            guard let d = try? Data(contentsOf: f), let t = String(data: d, encoding: .utf8), t != told,
                  let o = try? JSONSerialization.jsonObject(with: d) as? [String: Any] else { continue }
            told = t
            if let p = o["patch"] as? String, !taken.contains(p) {
                taken.insert(p)
                if dlopen(p, RTLD_NOW) == nil {
                    note("New look not applied: " + String(cString: dlerror()), bad: true)
                    continue
                }
                breath += 1
            }
            loadKnobs()
            bump()
            note(o["text"] as? String ?? "", bad: o["bad"] as? Bool ?? false)
        }
    }
}

// ------------------------------------------------------------------ the panel

struct TunePanel: View {
    @Bindable var desk: TuneDesk

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            VStack(alignment: .leading, spacing: 12) {
                HStack(spacing: 8) {
                    Circle().fill(desk.bad ? Color.red : Color.green).frame(width: 7, height: 7)
                    Text(desk.said).font(.system(size: 12)).foregroundStyle(.secondary).lineLimit(3).textSelection(.enabled)
                }
                Picker("Screen", selection: Binding(get: { desk.sample?.id ?? "" }, set: { id in desk.show(desk.samples.first { $0.id == id }, fresh: true) })) {
                    Text("My account (live)").tag("")
                    Divider()
                    ForEach(desk.samples) { Text($0.name).tag($0.id) }
                }
                if desk.sample == nil {
                    Toggle("Look only", isOn: $desk.lookOnly)
                    Text(desk.lookOnly ? "Nothing clicked in the window is sent, so it stays on this screen. To move on, use a sample." : "Clicks are live: answers are saved into your clone.")
                        .font(.system(size: 11)).foregroundStyle(desk.lookOnly ? Color.secondary : Color.orange)
                    Button("Continue from this screen with a sample") { desk.show(desk.path.first { $0.id.hasPrefix(desk.mineOn) }, fresh: true) }
                } else {
                    HStack {
                        Button("Previous screen") { desk.step(-1) }
                        Button("Next screen") { desk.step(1) }
                        Spacer()
                        Button("Replay") { desk.replay() }
                    }
                }
                Picker("Animation speed", selection: $desk.rate) {
                    Text("Normal").tag(1.0)
                    Text("Half speed").tag(0.5)
                    Text("5x slower").tag(0.2)
                }.pickerStyle(.segmented)
                Picker("Avatar", selection: $desk.face) {
                    Text("Mine").tag("mine")
                    Text("Sample photo").tag("sample")
                    Text("No photo").tag("none")
                }.pickerStyle(.segmented)
                Toggle("Dark", isOn: $desk.dark)
            }
            .padding(16)
            Divider()
            ScrollView {
                VStack(alignment: .leading, spacing: 18) {
                    ForEach(groups, id: \.self) { g in
                        VStack(alignment: .leading, spacing: 8) {
                            Text(g).font(.system(size: 13, weight: .semibold))
                            ForEach(desk.here.filter { $0.group == g }) { TuneRow(desk: desk, k: $0) }
                        }
                    }
                }
                .padding(16)
            }
            Divider()
            HStack {
                Text(desk.changed.isEmpty ? "No changes" : "\(desk.changed.count) changed").font(.system(size: 12)).foregroundStyle(.secondary)
                Spacer()
                Button("Reset all") { desk.undo() }.disabled(desk.changed.isEmpty)
                Button("Keep these") { desk.keep() }.buttonStyle(.borderedProminent).disabled(desk.changed.isEmpty)
            }
            .padding(12)
        }
        .frame(minWidth: 310, maxWidth: .infinity, minHeight: 400, maxHeight: .infinity, alignment: .topLeading)
    }

    private var groups: [String] { desk.here.reduce(into: []) { if !$0.contains($1.group) { $0.append($1.group) } } }
}

private struct TuneRow: View {
    let desk: TuneDesk
    let k: TuneKnob
    private var v: Double { desk.value(k) }
    var body: some View {
        HStack(spacing: 8) {
            Text(k.name).font(.system(size: 12)).frame(width: 104, alignment: .leading).lineLimit(1)
                .foregroundStyle(abs(v - k.value) > 0.0001 ? Color.orange : Color.primary)
                .help("Double-click to restore the original " + text(k.value)).onTapGesture(count: 2) { desk.set(k, k.value) }
            if k.kind != "number" {
                Spacer(minLength: 0)
                ColorPicker("", selection: Binding(get: { Self.color(v) }, set: { desk.set(k, Self.hex($0)) }), supportsOpacity: false).labelsHidden()
            } else {
                Slider(value: Binding(get: { v }, set: { desk.set(k, ($0 / k.step).rounded() * k.step) }), in: k.min...k.max).controlSize(.small)
                TextField("", value: Binding(get: { v }, set: { desk.set(k, $0) }), format: .number.precision(.fractionLength(0...3)))
                    .textFieldStyle(.plain).font(.system(size: 12).monospacedDigit()).multilineTextAlignment(.trailing).frame(width: 44)
            }
        }
    }
    private func text(_ v: Double) -> String { k.kind != "number" ? String(format: "#%06X", Int(v)) : v.formatted(.number.precision(.fractionLength(0...3))) }
    static func color(_ v: Double) -> Color {
        let n = UInt32(v)
        return Color(.sRGB, red: Double((n >> 16) & 0xFF) / 255, green: Double((n >> 8) & 0xFF) / 255, blue: Double(n & 0xFF) / 255)
    }
    static func hex(_ c: Color) -> Double {
        guard let n = NSColor(c).usingColorSpace(.sRGB) else { return 0 }
        func part(_ x: CGFloat) -> UInt32 { UInt32((min(1, max(0, x)) * 255).rounded()) }
        return Double(part(n.redComponent) << 16 | part(n.greenComponent) << 8 | part(n.blueComponent))
    }
}

// ------------------------------------------------------------------ the app

@MainActor
final class TuneDelegate: NSObject, NSApplicationDelegate {
    func applicationDidFinishLaunching(_ note: Notification) {
        NSApp.setActivationPolicy(.regular)
        TuneDesk.shared.start()
        NSApp.activate()
    }
    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }
}

@main
struct TuneApp: App {
    @NSApplicationDelegateAdaptor(TuneDelegate.self) var delegate
    var body: some Scene { Settings { EmptyView() } }
}
