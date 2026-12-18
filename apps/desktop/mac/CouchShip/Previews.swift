// Xcode live previews (compiling and rendering on every UI tweak is too slow). The same fake scenarios as the
// screenshots and the layout sweep (scripts/scenarios*.py through dump_scenarios.py), drawn the way
// LayoutSweepTests draws them, in Simplified Chinese. Open this file in Xcode, show the canvas
// (Editor › Canvas), and pick a preview from the tabs at its top; a change to any page redraws it.
// Another scenario: copy a #Preview and change the name (the keys of MINI / MAIN in scenarios*.py).

#if DEBUG
import SwiftUI

@MainActor
enum PreviewKit {
    /// zh-Hans, en, ja, ko, fr, es.
    static var language = "zh-Hans"

    private static let scenarios: [String: Any] = {
        let script = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("scripts/dump_scenarios.py")
        let p = Process()
        p.executableURL = URL(fileURLWithPath: "/usr/bin/python3")
        p.arguments = [script.path]
        let out = Pipe()
        p.standardOutput = out
        guard (try? p.run()) != nil else { return [:] }
        let data = out.fileHandleForReading.readDataToEndOfFile()
        p.waitUntilExit()
        return (try? JSONSerialization.jsonObject(with: data) as? [String: Any]) ?? [:]
    }()

    private static func scenario(_ kind: String, _ name: String) -> [String: Any]? {
        (scenarios[kind] as? [String: [String: Any]])?[name]
    }

    private static func setUp(_ sc: [String: Any]) -> StateStore {
        if let path = Bundle.main.path(forResource: language, ofType: "lproj") {
            previewStrings = Bundle(path: path)
        }
        Arg.override = ["CouchShip"] + (sc["args"] as? [String] ?? [])
        let store = StateStore(client: CoreClient(socketPath: "/tmp/none", version: "0"))
        if let data = try? JSONSerialization.data(withJSONObject: sc["state"] ?? [:]) {
            store.show(UIState.decode(data))
        }
        UpdateState.shared.phase = switch Arg.value("-CouchShipUpdate") {
        case "ask": .ask
        case "new": .available("1.0.1")
        case "updating": .updating
        case "fail": .failed
        default: .none
        }
        return store
    }

    private static func missing(_ what: String) -> AnyView {
        AnyView(Text(verbatim: "No such scenario: \(what) (see the names in scripts/scenarios*.py)").padding(40))
    }

    /// The mini window, 640 high; `today` borrows a main window scenario's "Today" data (today's
    /// suggestions come with it), `set` opens things in it (a page, what is open in place).
    static func mini(_ name: String, today: String? = nil, set: (MiniSelection, UIState) -> Void = { _, _ in }) -> some View {
        guard var sc = scenario("mini", name) else { return missing(name) }
        if let today, let main = scenario("main", today), let m = (main["state"] as? [String: Any])?["main"],
           var state = sc["state"] as? [String: Any] {
            state["main"] = m
            sc["state"] = state
        }
        let store = setUp(sc)
        let sel = MiniSelection()
        sel.hint = Arg.has("-CouchShipHint")
        sel.applyArgs(store.ui)
        set(sel, store.ui)
        return AnyView(
            MiniView(store: store, sel: sel, nav: MiniNav(answer: { _, _, _ in }, open: { _, _, _ in }, dismissHint: {}))
                .frame(width: MiniMetrics.width, height: 640)
                .environment(\.locale, Locale(identifier: language))
        )
    }

    /// The main window, at its default size unless given one.
    static func main(_ name: String, width: CGFloat = 1040, height: CGFloat = 680) -> some View {
        guard let sc = scenario("main", name) else { return missing(name) }
        let store = setUp(sc)
        let route = MainRoute()
        route.go(Arg.value("-CouchShipPage") ?? "decide", task: Arg.value("-CouchShipTask"), card: Arg.value("-CouchShipSelect"))
        if let k = Arg.value("-CouchShipExplain") { route.overlay = k }
        route.peopleFromArgs()
        return AnyView(
            MainView(store: store, route: route)
                .frame(width: width, height: height)
                .environment(\.locale, Locale(identifier: language))
        )
    }
}

#Preview("Mini · window waiting for you") { PreviewKit.mini("in-window-card") }
#Preview("Mini · many tasks running") { PreviewKit.mini("busy") }
#Preview("Mini · question with options") { PreviewKit.mini("question") }
#Preview("Mini · view all") { PreviewKit.mini("open-all") }
#Preview("Mini · plan page") { PreviewKit.mini("page-plan") }
#Preview("Mini · long command page") { PreviewKit.mini("page-longcmd") }
#Preview("Mini · new task") { PreviewKit.mini("page-new") }
#Preview("Mini · explainer page") { PreviewKit.mini("page-explain") }
#Preview("Mini · stuck and running expanded") { PreviewKit.mini("open-trouble") }
#Preview("Mini · today suggestions expanded") { PreviewKit.mini("open-suggestions") }
#Preview("Main · waiting for your decision") { PreviewKit.main("in-window") }
#Preview("Main · dragged to minimum") { PreviewKit.main("in-window", width: 940, height: 600) }
#Preview("Main · tasks") { PreviewKit.main("tasks") }
#Preview("Main · today") { PreviewKit.main("today") }
#Preview("Main · usage") { PreviewKit.main("usage-week") }
#endif
