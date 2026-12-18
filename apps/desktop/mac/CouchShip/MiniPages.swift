// The mini window's own pages: one thing
// that needs its full text — a long command or change, a question to pick or write, a plan, a
// release, a banner's explanation, a new task — takes the whole mini window, “‹ Back” on top, its
// buttons along the bottom where “Main window / New task” usually are. Answered or sent, it goes back to the
// list; “‹ Back” and Esc go back without sending. What is shown is the main window's own (AskBody,
// AnswerButtons, ExplainContent, NewTaskForm), in one column.

import SwiftUI

/// Which page the mini window shows instead of its list.
enum MiniPage: Equatable {
    /// A card answered on its own page (long, several picks, own words, a plan, a release).
    case card(String)
    /// A banner's explanation.
    case explain(String)
    case newTask
}

/// “‹ Back” and the page's name on top, what it says (scrolling), its buttons at the bottom.
struct MiniPageFrame<Content: View, Footer: View>: View {
    let title: String
    let back: () -> Void
    @ViewBuilder let content: () -> Content
    @ViewBuilder let footer: () -> Footer

    var body: some View {
        VStack(spacing: 0) {
            ZStack {
                // 「Permission  Run command」 where it fits, else its first words.
                ViewThatFits(in: .horizontal) {
                    Text(title).lineLimit(1)
                    Text(title.components(separatedBy: "  ").first ?? title).lineLimit(1)
                }
                .font(.system(size: 13, weight: .bold)).padding(.horizontal, 76)
                HStack {
                    Button(action: back) {
                        HStack(spacing: 2) {
                            Image(systemName: "chevron.left").font(.system(size: 12, weight: .semibold))
                            Text(L("mini.back"))
                        }
                        .font(.system(size: 13, weight: .semibold)).foregroundStyle(Color.csOrangeText)
                        .frame(minWidth: 44, minHeight: 28, alignment: .leading).contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .keyboardShortcut("[", modifiers: .command)
                    Spacer()
                }
            }
            .padding(.horizontal, 12).frame(height: 40)
            .overlay(alignment: .bottom) { Rectangle().fill(Color.csLine).frame(height: 1) }
            ScrollView(.vertical) {
                content()
                    .padding(.horizontal, 10).padding(.vertical, 12)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
            .scrollIndicators(.never)
            footer()
        }
    }
}

/// A card that needs its full text, answered here as at the end of the task's conversation in the main window.
struct MiniCardPage: View {
    let card: Card
    let task: TaskItem?
    let answer: (_ choice: String, _ reason: String?) -> Void
    let back: () -> Void
    @State private var parts = PartsAnswer()

    var body: some View {
        let name = task?.title ?? ""
        MiniPageFrame(title: CardText.type(card), back: back) {
            VStack(alignment: .leading, spacing: 11) {
                // Which task, and when it was started.
                HeadLayout {
                    if let p = ItemHeadText.projectLine(task?.project ?? card.project, title: name) {
                        Text(p).font(.system(size: 12, weight: .semibold)).foregroundStyle(Color.csBody).lineLimit(1).layoutValue(key: HeadLayout.Need.self, value: p)
                    }
                    if !name.isEmpty, name != CardText.title(card, task: task) {
                        Text(name).font(.system(size: 13)).foregroundStyle(Color.csSecondary).lineLimit(2).fixedSize(horizontal: false, vertical: true)
                    }
                    HStack(spacing: 0) { if let at = Fmt.corner(task?.startedAt) { StartedText(at: at) } }.layoutValue(key: HeadLayout.Trailing.self, value: true)
                }
                AskBody(card: card, task: task, parts: $parts, submit: { if let c = card.choice(parts) { answer(c, nil) } })
                if card.kind == "merge" { MergeDetails(card: card) }
            }
            .padding(.horizontal, 14).padding(.top, 12).padding(.bottom, 16)
            .frame(maxWidth: .infinity, alignment: .leading)
            .cardBox()
        } footer: {
            VStack(alignment: .leading, spacing: 8) { AnswerButtons(card: card, task: task, place: .task, parts: $parts, answer: answer) }
                .padding(.horizontal, 12).padding(.top, 10).padding(.bottom, 12)
                .background(Color.csCard)
                .overlay(alignment: .top) { Rectangle().fill(Color.csLine).frame(height: 1) }
        }
        .modifier(KeptParts(card: card.id, parts: $parts))
    }
}

/// A banner's explanation, as the main window's explain screen says it.
struct MiniExplainPage: View {
    let store: StateStore
    let sel: MiniSelection
    let kind: String

    var body: some View {
        MiniPageFrame(title: L("mini.explainTitle"), back: { sel.page = nil }) {
            VStack(alignment: .leading, spacing: 14) {
                ExplainContent(store: store, kind: kind, update: UpdateState.shared) { sel.page = nil }
            }
            .padding(.horizontal, 6)
        } footer: {
            EmptyView()
        }
    }
}

/// A new task from the mini window: the projects laid out to click, and at the
/// bottom the settings in a line over the same writing box as everywhere, as last
/// chosen here. Nothing is sent until “Send”; the words stay when it is left unsent.
struct MiniNewTaskPage: View {
    let store: StateStore
    @Bindable var sel: MiniSelection
    @State private var opening: String?
    @State private var started = false
    @State private var fails = 0
    @State private var failed: String?
    @State private var untrusted: String?
    @State private var confirmOfficial = false
    /// Sent, the computer not answered yet.
    @State private var askedAt: Date?
    @FocusState private var writing: Bool

    var body: some View {
        let s = store.ui
        MiniPageFrame(title: L("rail.newTask"), back: { leave() }) {
            VStack(alignment: .leading, spacing: 10) {
                if confirmOfficial { officialBox }
                if let fail = failed { failure(fail) }
                Text(L("new.whereSmall")).font(.system(size: 12)).foregroundStyle(Color.csSecondary)
                    .fixedSize(horizontal: false, vertical: true).padding(.horizontal, 4)
                ProjectRows(store: store, form: $sel.newTask, failed: { failed = $0 }, picked: { writing = true })
                // The helper and “Use Chrome” as two small cards.
                AgentChromeCards(form: $sel.newTask, state: s, small: true)
            }
        } footer: {
            NewTaskBox(form: $sel.newTask, state: s, phase: started ? .started : opening != nil ? .sending : .writing,
                       fails: fails, writing: $writing, askOfficial: { withAnimation(Motion.move) { confirmOfficial = true } },
                       send: { send(store.ui) }, askedAt: askedAt)
                .padding(.horizontal, 10).padding(.top, 6).padding(.bottom, 10)
                .overlay(alignment: .top) { Rectangle().fill(Color.csLine).frame(height: 1) }
        }
        .onAppear {
            // The helper and Chrome start over each time: the form itself stays for the words.
            sel.newTask.startOver()
            if !s.mini.projects.isEmpty, sel.newTask.picked(s)?.exists != true { sel.newTask.project = s.offered().first { $0.exists }?.id }
            writing = true
        }
        .onChange(of: s.results) { _, _ in follow(store.ui) }
    }

    private var officialBox: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(L("new.officialQ")).font(.system(size: 13, weight: .bold))
            Text(L("new.officialBody")).font(.system(size: 12)).foregroundStyle(Color.csSecondary)
                .fixedSize(horizontal: false, vertical: true)
            Button(L("new.officialYes")) { sel.newTask.setTier("official"); confirmOfficial = false }
                .buttonStyle(PillStyle(kind: .danger, height: 36, font: 13))
            Button(L("new.officialNo")) { confirmOfficial = false }
                .buttonStyle(PillStyle(kind: .gray, height: 36, font: 13))
        }
        .padding(12)
        .background(RoundedRectangle(cornerRadius: MiniMetrics.cardRadius, style: .continuous).fill(Color.csDangerBg.opacity(0.5)))
    }

    private func failure(_ text: String) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(L("new.failTitle")).font(.system(size: 13, weight: .bold))
            Text(text).font(.system(size: 12)).foregroundStyle(Color.csSecondary).fixedSize(horizontal: false, vertical: true)
            Text(L("new.kept")).font(.system(size: 12)).foregroundStyle(Color.csSecondary)
            if let path = untrusted {
                Button(L("new.openTerminal")) { NewTaskPage.openTerminal(path); failed = nil; untrusted = nil }
                    .buttonStyle(PillStyle(kind: .primary, height: 36, font: 13))
                Text(L("new.openTerminalSmall")).font(.system(size: 12)).foregroundStyle(Color.csSecondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .padding(12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(RoundedRectangle(cornerRadius: MiniMetrics.cardRadius, style: .continuous).fill(Color.csDangerBg.opacity(0.5)))
    }

    // ------------------------------------------------------------ sending, as the main window's page

    /// Back to the list with the words kept; from a suggestion nothing is lost by dropping it.
    private func leave() {
        if sel.newTask.daily != nil { sel.newTask = sel.newTask.next() }
        sel.page = nil
    }

    private func send(_ s: UIState) {
        guard sel.newTask.canSend(s), opening == nil, !started else { return }
        sel.newTask.remember()
        failed = nil
        untrusted = nil
        let a = sel.newTask.action(s)
        let actionId = a["action_id"] as? String
        opening = actionId ?? ""
        askedAt = Date()
        Task {
            let body = try? JSONSerialization.data(withJSONObject: a)
            let r = try? await store.client.action(json: body ?? Data())
            askedAt = nil
            if let why = NewTaskForm.refused(r, daily: actionId != nil) {
                opening = nil
                failed = why
                fails += 1
            } else if actionId == nil {
                opening = r?["msg_id"] as? String
                follow(store.ui)
            }
        }
    }

    /// The result of what was sent: started → back to the list (the task shows in it); refused →
    /// say why here, the words kept.
    private func follow(_ s: UIState) {
        if sel.newTask.daily != nil, let id = opening,
           let r = s.results.array.first(where: { $0["type"].string == "daily.action.result" && $0["action_id"].string == id }) {
            opening = nil
            if r["outcome"].string == "applied" {
                done()
            } else {
                failed = L("new.failOther %@", r["reason"].string ?? "")
                fails += 1
            }
            return
        }
        guard let id = opening, !id.isEmpty,
              let r = s.results.array.first(where: { $0["new_msg_id"].string == id || $0["req_msg_id"].string == id }) else { return }
        opening = nil
        switch r["outcome"].string {
        case "started":
            done()
        case "not_trusted":
            failed = L("new.failTrust")
            untrusted = sel.newTask.picked(s)?.path
            fails += 1
        case "unknown_model", "bad_effort": failed = L("new.failModel"); fails += 1
        default: failed = L("new.failOther %@", r["message"].string ?? ""); fails += 1
        }
    }

    /// “✓ Started” for a moment, then back to the list (the task shows in it).
    private func done() {
        withAnimation(Motion.move) { started = true }
        Task {
            try? await Task.sleep(for: .seconds(Motion.delivered))
            started = false
            sel.newTask = sel.newTask.next()
            sel.page = nil
        }
    }
}

extension NewTaskForm {
    /// The next new task: the same project and settings, nothing written, not from a suggestion; the
    /// helper and “Use Chrome” start over (Chrome off each time, the helper None, as the phone and
    /// the main window).
    func next() -> NewTaskForm {
        var f = self
        f.text = ""
        f.files = []
        f.daily = nil
        f.startOver()
        return f
    }

    /// The helper back to None and “Use Chrome” off: each time the new task page opens.
    mutating func startOver() {
        agent = nil
        chrome = nil
    }
}
