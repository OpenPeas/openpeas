// Work a task left running after its turn ended, said for what it is and stopped one piece at a time
// (the same as the phone's `screens/task/background.ts` and `BackgroundSheet.tsx`): the window's
// own plain sentence, never a command's text; a click on the line opens “Still running in the background” as a page, one row a piece,
// when it started, “Stop” on the right; a stop shows “Stopped · Undo” at once and goes after 4 seconds (Motion.undo).
import SwiftUI

/// The computer's `background` on a task (`BackgroundWork`).
struct BgWork: Decodable, Equatable {
    var n: Int
    var items: [BgPiece]

    enum CodingKeys: String, CodingKey { case n, items }
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        n = (try? c.decode(Int.self, forKey: .n)) ?? 0
        items = (try? c.decode([BgPiece].self, forKey: .items)) ?? []
    }
}

struct BgPiece: Decodable, Equatable, Hashable {
    var id: String?
    var kind: String
    var what: String?
    var since: Date?

    enum CodingKeys: String, CodingKey { case id, kind, what, since }
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        id = (try? c.decode(String.self, forKey: .id)).flatMap { $0.isEmpty ? nil : $0 }
        kind = (try? c.decode(String.self, forKey: .kind)) ?? ""
        what = (try? c.decode(String.self, forKey: .what)).flatMap { $0.trimmingCharacters(in: .whitespaces).isEmpty ? nil : $0 }
        since = ISO.date(try? c.decode(String.self, forKey: .since))
    }
}

enum BgText {
    /// Claude Code's kinds for watching a published page (never seen in a report yet: known by name).
    static func watching(_ kind: String) -> Bool {
        let k = kind.lowercased()
        return ["artifact", "live", "watch", "subscri"].contains { k.contains($0) }
    }

    static func piece(_ p: BgPiece) -> String {
        if watching(p.kind) { return L("bg.watch") }
        let w = p.what.map { Fmt.flat($0) }
        switch p.kind {
        case "shell": return w.map { L("bg.cmd %@", $0) } ?? L("bg.cmdBare")
        case "subagent": return w.map { L("bg.helper %@", $0) } ?? L("bg.helperBare")
        case "monitor": return w.map { L("bg.monitor %@", $0) } ?? L("bg.monitorBare")
        case "workflow": return w.map { L("bg.flow %@", $0) } ?? L("bg.flowBare")
        default: return w.map { L("bg.other %@", $0) } ?? L("run.behind")
        }
    }

    /// The small word for its kind on the detail: Helper, Background command, Watching, A workflow.
    static func kind(_ k: String) -> String {
        if watching(k) { return L("bg.kindWatch") }
        switch k {
        case "shell": return L("bg.kindShell")
        case "subagent": return L("bg.kindHelper")
        case "monitor": return L("bg.kindMonitor")
        case "workflow": return L("bg.kindFlow")
        default: return L("bg.kindOther")
        }
    }

    /// How much a helper has done, as the conversation's process says it, only what it did.
    static func counts(_ c: [String: Any]) -> String {
        let order: [(String, String)] = [("command", "bg.nRun %lld"), ("edit", "bg.nEdit %lld"), ("read", "bg.nRead %lld"),
                                         ("search", "bg.nSearch %lld"), ("agent", "bg.nAgent %lld"), ("web", "bg.nWeb %lld")]
        return order.compactMap { k, key in (c[k] as? Int).flatMap { $0 > 0 ? L(key, $0) : nil } }.joined(separator: L("bg.sep"))
    }

    /// The step it is at now.
    static func now(_ n: [String: Any]?) -> String? {
        guard let n, let k = n["kind"] as? String else { return nil }
        let w = (n["what"] as? String).map { ($0 as NSString).lastPathComponent }
        switch k {
        case "read": return w.map { L("bg.nowRead %@", $0) } ?? L("bg.nowOther")
        case "edit": return w.map { L("bg.nowEdit %@", $0) } ?? L("bg.nowOther")
        case "search": return L("bg.nowSearch")
        case "web": return L("bg.nowWeb")
        case "command": return L("bg.nowCmd")
        case "agent": return L("bg.nowAgent")
        default: return L("bg.nowOther")
        }
    }

    /// The line on Home, Tasks and under the conversation: one piece said, several counted with the first.
    static func line(_ b: BgWork?) -> String {
        guard let b, let first = b.items.first else { return L("run.behind") }
        let one = piece(first)
        return b.n > 1 ? L("bg.many %lld %@", b.n, one) : one
    }

    static func stoppable(_ b: BgWork?) -> [BgPiece] { (b?.items ?? []).filter { $0.id != nil } }
}

/// “Still running in the background” as a page of the main window (as on the phone: the popover it was is too
/// small to decide from). “Back” goes back to where it was opened from; with nothing left running, back at once.
struct BackgroundPage: View {
    let store: StateStore
    let route: MainRoute

    var body: some View {
        let s = store.view([.tasks])
        let task = route.task.flatMap { id in s.mini.tasks.first { $0.id == id } }
        VStack(alignment: .leading, spacing: 12) {
            PageBar(title: task?.name ?? L("bg.kindOther"), back: { route.leaveBackground() })
            ScrollView {
                if let task, let w = task.background, !w.items.isEmpty {
                    BackgroundBody(taskId: task.id, work: w)
                        .frame(maxWidth: 680, alignment: .leading)
                        .frame(maxWidth: .infinity, alignment: .leading)
                } else {
                    Text(L("bg.doneTitle")).font(.system(size: 14)).foregroundStyle(Color.csSecondary)
                        .frame(maxWidth: .infinity, alignment: .leading).padding(16)
                }
            }
        }
        .padding(20)
        .environment(store)
    }
}

/// What the page shows: one piece goes straight to its detail, several are listed first (a click opens one). The detail
/// is what Claude wrote: its words for it, what it sent a helper to do (whole, “Show all”), what the helper has been doing
/// (how much, the step now), its report once over; at the bottom “Stop this” with 4 seconds to undo. The fixed
/// explanation it had is gone.
struct BackgroundBody: View {
    let taskId: String
    let work: BgWork
    @Environment(StateStore.self) private var store
    @State private var gone: Set<String> = []
    @State private var picked: String?

    var body: some View {
        let left = work.items.filter { $0.id.map { !gone.contains($0) } ?? true }
        let one = left.count == 1 ? left.first : nil
        Group {
            if let p = (picked.flatMap { id in left.first { $0.id == id } } ?? one), let id = p.id {
                BgDetailView(taskId: taskId, piece: p, back: left.count > 1 ? { withAnimation(Motion.move) { picked = nil } } : nil) {
                    withAnimation(Motion.removal) { _ = gone.insert(id); picked = nil }
                }
                .id(id)
            } else {
                VStack(alignment: .leading, spacing: 10) {
                    Text(L("bg.listTitle %lld", max(left.count, work.n))).font(.system(size: 15, weight: .semibold)).foregroundStyle(Color.csText)
                    // One card a piece, a gap between.
                    VStack(alignment: .leading, spacing: 8) {
                        ForEach(left, id: \.self) { p in
                            Button { withAnimation(Motion.move) { picked = p.id } } label: {
                                BgRow(taskId: taskId, piece: p) { if let id = p.id { withAnimation(Motion.removal) { _ = gone.insert(id) } } }
                                    .padding(.horizontal, 12)
                                    .background(RoundedRectangle(cornerRadius: 10, style: .continuous).fill(Color.csCard))
                                    .contentShape(Rectangle())
                            }
                            .buttonStyle(.plain)
                            .transition(.opacity)
                        }
                    }
                }
            }
        }
        .padding(.horizontal, 4)
    }
}

/// One piece told in full: asked of the core when shown, and every 3 seconds while it still runs.
private struct BgDetailView: View {
    let taskId: String
    let piece: BgPiece
    let back: (() -> Void)?
    let onGone: () -> Void
    @Environment(StateStore.self) private var store
    @State private var d: [String: Any] = [:]
    @State private var open = false
    @State private var stopping: Task<Void, Never>?
    @State private var stopped = false

    private var running: Bool { (d["running"] as? Bool) ?? true }

    var body: some View {
        let kind = BgText.kind(d["kind"] as? String ?? piece.kind)
        let since = (d["since"] as? String).flatMap(ISO.date) ?? piece.since
        let what = (d["what"] as? String) ?? piece.what ?? kind
        let brief = d["brief"] as? String
        let report = d["report"] as? String
        let counts = BgText.counts(d["counts"] as? [String: Any] ?? [:])
        ScrollView {
            VStack(alignment: .leading, spacing: 12) {
                if let back {
                    Button(action: back) { Label(L("bg.listBack"), systemImage: "chevron.left").font(.system(size: 13)) }
                        .buttonStyle(.plain).foregroundStyle(Color.csSecondary)
                }
                VStack(alignment: .leading, spacing: 3) {
                    Text(verbatim: since.map { kind + " · " + L("bg.started %@", Fmt.time.string(from: $0)) } ?? kind)
                        .font(.system(size: 12)).foregroundStyle(Color.csSecondary)
                    Text(verbatim: what).font(.system(size: 17, weight: .bold)).foregroundStyle(Color.csText).fixedSize(horizontal: false, vertical: true)
                    if !running { Text(L("bg.doneTitle")).font(.system(size: 12, weight: .semibold)).foregroundStyle(Color.csRunText) }
                }
                if let brief {
                    block(L("bg.brief")) {
                        Text(verbatim: brief).font(.system(size: 13)).foregroundStyle(Color.csText).lineLimit(open ? nil : 6)
                            .fixedSize(horizontal: false, vertical: true).textSelection(.enabled)
                        if brief.count > 240 || brief.split(separator: "\n").count > 6 {
                            Button(L(open ? "bg.collapse" : "bg.expand")) { withAnimation(Motion.move) { open.toggle() } }
                                .buttonStyle(.plain).font(.system(size: 12, weight: .semibold)).foregroundStyle(Color.csOrangeText)
                        }
                    }
                }
                // A background command: the dark block of the task's page, coloured, three lines; a click shows all of it and
                // folds it again (as on the phone; it used to be folded behind “Click to see”, in one colour).
                if let command = d["command"] as? String {
                    block(L("bg.command")) {
                        CommandBlock(command: command, lines: 3)
                    }
                }
                if (d["kind"] as? String) == "shell" || d["command"] != nil {
                    block(L("bg.output")) {
                        if let out = d["output"] as? [String], !out.isEmpty {
                            Text(verbatim: out.joined(separator: "\n")).font(.system(size: 12, design: .monospaced)).foregroundStyle(Color.csText)
                                .fixedSize(horizontal: false, vertical: true).textSelection(.enabled)
                        } else {
                            Text(L("bg.noOutput")).font(.system(size: 13)).foregroundStyle(Color.csSecondary)
                        }
                        if running {
                            HStack(spacing: 6) {
                                Spinner(size: .mini)
                                Text(L("bg.stillRunning")).font(.system(size: 13, weight: .semibold)).foregroundStyle(Color.csRunText)
                            }
                        }
                    }
                }
                if !running, let report {
                    block(L("bg.report")) { Markdown(text: report) }
                } else if !counts.isEmpty || d["now"] != nil {
                    block(L("bg.doing")) {
                        if !counts.isEmpty { Text(verbatim: counts).font(.system(size: 13)).foregroundStyle(Color.csSecondary) }
                        if running, let now = BgText.now(d["now"] as? [String: Any]) {
                            HStack(spacing: 6) {
                                Spinner(size: .mini)
                                Text(verbatim: now).font(.system(size: 13, weight: .semibold)).foregroundStyle(Color.csRunText).lineLimit(2)
                            }
                        }
                    }
                }
                if running {
                    HStack {
                        Spacer()
                        if stopped || stopping != nil {
                            Text(L("bg.stopped")).font(.system(size: 13, weight: .semibold)).foregroundStyle(Color.csSecondary)
                            if stopping != nil, !stopped {
                                Button(L("today.undo")) { stopping?.cancel(); stopping = nil }
                                    .buttonStyle(PillStyle(kind: .mild, height: 26, font: 12, hPad: 12)).fixedSize()
                            }
                        } else {
                            // A whole-width card at the bottom (it was a red line floating mid-page)
                            Button(action: stop) {
                                Text(L("bg.stopThis")).font(.system(size: 14, weight: .semibold)).foregroundStyle(Color.csRedText)
                                    .frame(maxWidth: .infinity, minHeight: 40)
                                    .background(RoundedRectangle(cornerRadius: 10, style: .continuous).fill(Color.csCard))
                                    .contentShape(Rectangle())
                            }
                            .buttonStyle(.plain)
                        }
                        Spacer()
                    }
                    .padding(.top, 4)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .frame(maxHeight: 560)
        .task {
            while !Task.isCancelled {
                await fetch()
                if !running { break }
                try? await Task.sleep(for: .seconds(3))
            }
        }
    }

    @ViewBuilder private func block(_ title: String, @ViewBuilder _ content: () -> some View) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(title).font(.system(size: 12, weight: .semibold)).foregroundStyle(Color.csSecondary)
            content()
        }
        .padding(12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(RoundedRectangle(cornerRadius: 10, style: .continuous).fill(Color.csCard))
    }

    private func fetch() async {
        guard let id = piece.id,
              let body = try? JSONSerialization.data(withJSONObject: ["type": "backgroundDetail", "task_id": taskId, "bg_id": id]),
              let r = try? await store.client.action(json: body), let detail = r["detail"] as? [String: Any] else { return }
        d = detail
    }

    private func stop() {
        guard let id = piece.id else { return }
        stopping = Task { @MainActor in
            try? await Task.sleep(for: .seconds(Motion.undo))
            guard !Task.isCancelled else { return }
            stopped = true
            store.act(["type": "stopBackground", "task_id": taskId, "bg_id": id])
            try? await Task.sleep(for: .milliseconds(600))
            onGone()
        }
    }
}

private struct BgRow: View {
    let taskId: String
    let piece: BgPiece
    let onGone: () -> Void
    @Environment(StateStore.self) private var store
    @State private var state: Phase = .idle
    @State private var pending: Task<Void, Never>?

    enum Phase: Equatable { case idle, undo, sent }

    var body: some View {
        HStack(alignment: .center, spacing: 10) {
            VStack(alignment: .leading, spacing: 2) {
                Text(verbatim: BgText.piece(piece)).font(.system(size: 13)).foregroundStyle(Color.csBody)
                    .fixedSize(horizontal: false, vertical: true)
                if let sub {
                    Text(verbatim: sub.0).font(.system(size: 12)).foregroundStyle(sub.1)
                }
            }
            Spacer(minLength: 8)
            if piece.id != nil {
                switch state {
                case .idle: button(L("bg.stop"), stop)
                case .undo: button(L("today.undo"), undo)
                case .sent: EmptyView()
                }
            }
        }
        .padding(.vertical, 8)
        // Gone within the 4 seconds (the list closed, the page left) = not undone: stop it now. It used to drop the
        // stop with the timer — “Stopped” on screen, nothing sent (the same on the phone).
        .onDisappear {
            guard state == .undo, let id = piece.id else { return }
            pending?.cancel()
            pending = nil
            store.act(["type": "stopBackground", "task_id": taskId, "bg_id": id])
        }
    }

    private var sub: (String, Color)? {
        switch state {
        case .undo, .sent: return (L("bg.stopped"), .csSecondary)
        case .idle: return piece.since.map { (L("bg.started %@", Fmt.time.string(from: $0)), .csSecondary) }
        }
    }

    /// The same pill “Undo” is elsewhere (SuggestionParts).
    private func button(_ title: String, _ action: @escaping () -> Void) -> some View {
        Button(title, action: action).buttonStyle(PillStyle(kind: .mild, height: 28, font: 13, hPad: 14)).fixedSize()
    }

    private func stop() {
        guard let id = piece.id else { return }
        state = .undo
        pending = Task { @MainActor in
            try? await Task.sleep(for: .seconds(Motion.undo))
            guard !Task.isCancelled else { return }
            state = .sent
            // What it did shows in the next state: stopped, the window reports the list without it; not stopped, it is
            // still on the line once this closes.
            store.act(["type": "stopBackground", "task_id": taskId, "bg_id": id])
            onGone()
        }
    }

    private func undo() {
        pending?.cancel()
        state = .idle
    }
}
