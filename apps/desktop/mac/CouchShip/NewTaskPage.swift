// “New task”: the mark and the title,
// every project laid out to click, and at the bottom the settings in a line over the same writing box
// a task has. Return sends; what is half written stays when you go to another page.
// “Send” starts it on this computer, the result opens its task.

import AppKit
import SwiftUI

struct NewTaskPage: View {
    let store: StateStore
    @Bindable var route: MainRoute
    /// Opened: the green tick on the button for a moment before going to it.
    @State private var started = false
    @State private var fails = 0
    @State private var failed: String?
    /// The folder of a start Claude Code refused as not trusted: the sheet offers Terminal.
    @State private var untrusted: String?
    @State private var confirmOfficial = false
    /// Sent, the computer not answered yet.
    @State private var askedAt: Date?
    @FocusState private var writing: Bool

    var body: some View {
        let s = store.ui
        VStack(spacing: 10) {
            projects
            NewTaskBox(form: $route.newForm, state: s, phase: started ? .started : route.newOpening != nil ? .sending : .writing,
                       fails: fails, writing: $writing, askOfficial: { confirmOfficial = true },
                       send: { send(store.ui) }, askedAt: askedAt)
                .padding(.horizontal, 14).padding(.bottom, 14)
        }
        .cardBox(radius: 22)
        .overlay { overlays(s) }
        .clipShape(RoundedRectangle(cornerRadius: 22, style: .continuous))
        .animation(Motion.move, value: failed != nil || confirmOfficial)
        .onAppear { appear(s) }
        .onDisappear {
            // From a suggestion nothing is lost by leaving: it stays on “Today”.
            if route.newForm.daily != nil, route.newOpening == nil { route.newForm = NewTaskForm.open() }
        }
        .onChange(of: route.newForm.text) { _, _ in route.newForm.keepWords() }
        .onChange(of: route.newForm.project) { _, _ in route.newForm.keepWords() }
        // The projects can arrive after the page opened: pick the latest one then.
        .onChange(of: s.mini.projects.map(\.id)) { _, _ in pickLatest() }
    }

    private func appear(_ s: UIState) {
        if route.newOpening != nil {
            NewTaskFollow.check(route, s)   // asked for before going to another page
        } else if let d = route.draft {
            let words = NewTaskForm.open().text
            route.newForm = NewTaskForm(draft: d)
            if d.daily == nil, d.text.isEmpty { route.newForm.text = words }
        } else if route.newForm.text.isEmpty, route.newForm.files.isEmpty {
            route.newForm = NewTaskForm.open()
        }
        route.draft = nil
        pickLatest()
        writing = true
    }

    private func pickLatest() {
        let s = store.ui
        // Right after CouchShip starts the list is not here yet: the project kept with the words stays.
        guard !s.mini.projects.isEmpty else { return }
        if route.newForm.picked(s)?.exists != true { route.newForm.project = s.offered().first { $0.exists }?.id }
    }

    /// The mark, the title and the projects, down against the writing box; more projects than fit
    /// scroll as one page, and the picked one is in sight.
    private var projects: some View {
        GeometryReader { g in
            ScrollViewReader { proxy in
                ScrollView(.vertical) {
                    VStack(spacing: 0) {
                        Spacer(minLength: 20)
                        Image(nsImage: NSApp.applicationIconImage).resizable().frame(width: 80, height: 80).accessibilityHidden(true)
                        Text(L("rail.newTask")).font(.system(size: 24, weight: .bold)).padding(.top, 10)
                        Text(L("new.whereSmall")).font(.system(size: 13)).foregroundStyle(Color.csSecondary)
                            .multilineTextAlignment(.center).fixedSize(horizontal: false, vertical: true).padding(.top, 5).padding(.bottom, 24)
                        ProjectRows(store: store, form: $route.newForm, failed: { failed = $0 }, picked: { writing = true })
                        // The helper and “Use Chrome” as two cards under the projects.
                        AgentChromeCards(form: $route.newForm, state: store.ui).padding(.top, 12)
                    }
                    .padding(.horizontal, 18).padding(.bottom, 8)
                    .frame(maxWidth: .infinity, minHeight: g.size.height)
                }
                .scrollIndicators(.automatic)
                .overlay(alignment: .bottom) {
                    LinearGradient(colors: [Color.csCard.opacity(0), Color.csCard], startPoint: .top, endPoint: .bottom)
                        .frame(height: 14).allowsHitTesting(false)
                }
                .onAppear { if let p = route.newForm.project { proxy.scrollTo(p) } }
            }
        }
    }

    /// The folder a new task could not start in because Claude Code has not trusted it: Terminal
    /// opens `claude` there once, the person trusts it there (the way the error itself says).
    static func openTerminal(_ path: String) {
        let quoted = "'" + path.replacingOccurrences(of: "'", with: "'\\''") + "'"
        let script = "#!/bin/zsh -l\ncd \(quoted) || exit 1\ncommand -v claude >/dev/null && exec claude\nexec \"$HOME/.local/bin/claude\"\n"
        let url = FileManager.default.temporaryDirectory.appendingPathComponent("couchship-trust-\(UUID().uuidString.prefix(8)).command")
        do {
            try script.write(to: url, atomically: true, encoding: .utf8)
            try FileManager.default.setAttributes([.posixPermissions: 0o755], ofItemAtPath: url.path)
            NSWorkspace.shared.open(url)
        } catch {}
    }

    // ------------------------------------------------------------ sending and what came of it

    private func send(_ s: UIState) {
        let f = route.newForm
        guard f.canSend(s), route.newOpening == nil, !started else { return }
        f.remember()
        let a = f.action(s)
        let actionId = a["action_id"] as? String
        route.newOpening = actionId ?? ""
        route.openingFail = nil
        route.openingNew = OpeningNew(text: f.text.trimmingCharacters(in: .whitespacesAndNewlines), project: f.picked(s)?.name ?? "",
                                      files: f.files, daily: actionId != nil, at: Date())
        // The tick at once, then the task page shows it opening; the
        // computer's answer is followed there (NewTaskFollow), not waited for here.
        withAnimation(Motion.move) { started = true }
        Task {
            try? await Task.sleep(for: .milliseconds(250))
            started = false
            if route.page == "new" { route.go("task", task: nil) }
        }
        Task {
            let body = try? JSONSerialization.data(withJSONObject: a)
            let r = try? await store.client.action(json: body ?? Data())
            if let why = NewTaskForm.refused(r, daily: actionId != nil) {
                route.newOpening = nil
                route.openingFail = OpeningFail(why: why)
            } else if actionId == nil {
                route.newOpening = r?["msg_id"] as? String
                NewTaskFollow.check(route, store.ui, store: store)
            }
        }
    }

    @ViewBuilder private func overlays(_ s: UIState) -> some View {
        // A start that could not be, said here when this page shows (back to it before the answer came).
        if let fail = failed ?? (route.openingFail != nil && route.page == "new" ? route.openingFail?.why : nil) {
            let path = untrusted ?? route.openingFail?.untrusted
            let dismiss = { failed = nil; untrusted = nil; route.openingFail = nil; route.openingNew = nil }
            sheet {
                Text(L("new.failTitle")).font(.system(size: 16, weight: .bold))
                Text(fail).font(.system(size: 13)).foregroundStyle(Color.csSecondary).fixedSize(horizontal: false, vertical: true)
                Text(L("new.kept")).font(.system(size: 12)).foregroundStyle(Color.csSecondary)
                if let path {
                    Button(L("new.openTerminal")) { Self.openTerminal(path); dismiss() }
                        .buttonStyle(PillStyle(kind: .primary, height: 38, font: 14))
                    Text(L("new.openTerminalSmall")).font(.system(size: 12)).foregroundStyle(Color.csSecondary).fixedSize(horizontal: false, vertical: true)
                }
                Button(L("mini.hintOk"), action: dismiss).buttonStyle(PillStyle(kind: .gray, height: 38, font: 14))
            }
        } else if confirmOfficial {
            sheet {
                Text(L("new.officialQ")).font(.system(size: 16, weight: .bold))
                Text(L("new.officialBody")).font(.system(size: 13)).foregroundStyle(Color.csSecondary).fixedSize(horizontal: false, vertical: true)
                Button(L("new.officialYes")) { route.newForm.setTier("official"); confirmOfficial = false }.buttonStyle(PillStyle(kind: .danger, height: 40, font: 14))
                Button(L("new.officialNo")) { confirmOfficial = false }.buttonStyle(PillStyle(kind: .gray, height: 40, font: 14))
            }
        }
    }

    private func sheet<V: View>(@ViewBuilder _ v: () -> V) -> some View {
        ZStack {
            Color.black.opacity(0.15).transition(.opacity)
            VStack(alignment: .leading, spacing: 12) { v() }
                .padding(24).frame(width: 380)
                .background(RoundedRectangle(cornerRadius: 22, style: .continuous).fill(Color.csCard).shadow(color: .black.opacity(0.2), radius: 24, y: 8))
                .transition(Motion.overlay)
        }
    }
}

extension NewTaskForm {
    init(project: String?) {
        self.init()
        self.project = project
    }
}

/// Lays its children left to right and starts a new line when the next one doesn't fit.
struct FlowLayout: Layout {
    var spacing: CGFloat = 8
    /// Each row against the right edge.
    var trailing = false

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let rows = arrange(proposal.width ?? .infinity, subviews)
        let h = rows.map(\.height).reduce(0, +) + spacing * CGFloat(max(0, rows.count - 1))
        let w = rows.map(\.width).max() ?? 0
        return CGSize(width: proposal.width ?? w, height: h)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        var y = bounds.minY
        for row in arrange(bounds.width, subviews) {
            var x = trailing ? bounds.maxX - row.width : bounds.minX
            for i in row.items {
                let size = subviews[i].sizeThatFits(.unspecified)
                subviews[i].place(at: CGPoint(x: x, y: y), proposal: ProposedViewSize(size))
                x += size.width + spacing
            }
            y += row.height + spacing
        }
    }

    private struct Row { var items: [Int] = []; var width: CGFloat = 0; var height: CGFloat = 0 }

    private func arrange(_ maxWidth: CGFloat, _ subviews: Subviews) -> [Row] {
        var rows = [Row()]
        for (i, v) in subviews.enumerated() {
            let size = v.sizeThatFits(.unspecified)
            let extra = rows[rows.count - 1].items.isEmpty ? size.width : size.width + spacing
            if rows[rows.count - 1].width + extra > maxWidth, !rows[rows.count - 1].items.isEmpty {
                rows.append(Row())
            }
            let w = rows[rows.count - 1].items.isEmpty ? size.width : size.width + spacing
            rows[rows.count - 1].items.append(i)
            rows[rows.count - 1].width += w
            rows[rows.count - 1].height = max(rows[rows.count - 1].height, size.height)
        }
        return rows
    }
}
