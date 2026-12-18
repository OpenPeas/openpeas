// A new task just sent (the same on the phone): the round button
// ticks at once and the window goes to the task, the words and pictures already there, “The computer is opening this
// task” under them; once the computer started it, its real page takes over. Could not start: the
// reason there, “Go back and edit” back to the new task page with the words and pictures still in it.
//
// While it opens the page is laid out as a task's own page: the same bar on top (the name, the
// project by its short name), the time over the words, and the message box at the bottom, which works: what is
// written shows at once and is said to the task, in order, once the computer started it. The round button with
// nothing written is “Stop”: the task is not opened, back to the new task page with everything in it. No menu
// yet: nothing in it can be used before the computer has the task. “The window got it” is not written here.

import AppKit
import SwiftUI

/// What was sent, shown until the computer says how it went.
struct OpeningNew: Equatable {
    let text: String
    let project: String
    let files: [URL]
    /// From a suggestion (its `daily.action`): started, it opens the task list.
    let daily: Bool
    let at: Date
}

/// Why it could not start; `untrusted`: the folder Claude Code has not trusted (Terminal offered).
struct OpeningFail: Equatable {
    let why: String
    var untrusted: String? = nil
}

/// Follows the start asked for, whatever page shows (the main window watches the results).
@MainActor
enum NewTaskFollow {
    static func check(_ route: MainRoute, _ s: UIState, store: StateStore? = nil) {
        // Given up while it opened: started all the same, it is stopped (the request itself cannot be taken back).
        if let dropped = route.openingDropped,
           let r = s.results.array.first(where: { $0["new_msg_id"].string == dropped || $0["req_msg_id"].string == dropped }) {
            route.openingDropped = nil
            if r["outcome"].string == "started", let task = r["task_id"].string { store?.act(["type": "stop", "task_id": task]) }
        }
        guard let id = route.newOpening, !id.isEmpty else { return }
        // From a suggestion: its `daily.action.result`; started → the task list (it has no task id).
        if route.newForm.daily != nil || route.openingNew?.daily == true,
           let r = s.results.array.first(where: { $0["type"].string == "daily.action.result" && $0["action_id"].string == id }) {
            route.newOpening = nil
            if r["outcome"].string == "applied" {
                let looking = watching(route)
                finish(route)
                if looking { route.go("tasks") }
            } else {
                route.openingFail = OpeningFail(why: L("new.failOther %@", r["reason"].string ?? ""))
            }
            return
        }
        guard let r = s.results.array.first(where: { $0["new_msg_id"].string == id || $0["req_msg_id"].string == id }) else { return }
        route.newOpening = nil
        switch r["outcome"].string {
        case "started":
            let task = r["task_id"].string
            let looking = watching(route)
            // What was written while it opened: said to it now, in the order written, as words said on its own page.
            let said = route.openingQueue
            if let task, let store, !said.isEmpty {
                Task { for t in said { await Outbox.shared.send(store, task: task, text: t) } }
            }
            finish(route)
            guard looking else { return }
            // In the list, opened in their own terminal when clicked.
            if Terminals.shared.theirs { return route.go("tasks") }
            if let task { Terminals.shared.expect(task) }
            // Its page goes on with “Working” from when it was sent.
            if let task, let at = route.openingNew?.at { Outbox.shared.opened(task, at: at) }
            route.go("task", task: task)
        case "not_trusted":
            route.openingFail = OpeningFail(why: L("new.failTrust"), untrusted: route.newForm.picked(s)?.path)
        case "unknown_model", "bad_effort":
            route.openingFail = OpeningFail(why: L("new.failModel"))
        default:
            route.openingFail = OpeningFail(why: L("new.failOther %@", r["message"].string ?? ""))
        }
    }

    /// The opening page is what shows.
    static func watching(_ route: MainRoute) -> Bool { route.page == "task" && route.task == nil && route.openingNew != nil }

    /// Started: the new task page is fresh for the next one.
    static func finish(_ route: MainRoute) {
        if route.newForm.daily == nil { route.newForm.text = ""; route.newForm.keepWords() }
        route.newForm = NewTaskForm.open()
        route.openingNew = nil
        route.openingFail = nil
        route.openingQueue = []
    }

    /// “Go back and edit”: back to the new task page, what was written still there (it was never cleared); what was written
    /// while it opened goes after it, a line each, so that nothing is lost.
    static func backToEdit(_ route: MainRoute) {
        let more = route.openingQueue.filter { !$0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
        if !more.isEmpty { route.newForm.text = ([route.newForm.text] + more).joined(separator: "\n") }
        route.openingQueue = []
        route.openingNew = nil
        route.openingFail = nil
        route.newOpening = nil
        route.go("new")
    }

    /// “Stop” while it opens: this task is not opened. The computer may have it already:
    /// its answer is still followed, and a task that started is stopped.
    static func giveUp(_ route: MainRoute) {
        if let id = route.newOpening, !id.isEmpty, route.openingNew?.daily != true { route.openingDropped = id }
        backToEdit(route)
    }

    /// What is written while it opens is kept (to be said once it started): only for a task of its own that the
    /// computer has not refused. One started from a suggestion gives no task to say it to.
    static func takesMore(_ route: MainRoute) -> Bool { route.openingNew?.daily == false && route.openingFail == nil }
}

/// The task as it opens: its words and pictures, “Starting this task on the computer” under them, or why it could not.
struct OpeningTaskView: View {
    let store: StateStore
    @Bindable var route: MainRoute
    let o: OpeningNew
    @State private var text = ""
    @FocusState private var focused: Bool

    var body: some View {
        VStack(spacing: 0) {
            // The same bar as a task's own page: the name (its first line until the window names itself), the project
            // by its short name. No task yet, so no menu: nothing in it could be used.
            DetailBar(store: store, task: nil, name: o.text.split(separator: "\n").first.map(String.init) ?? o.text, project: o.project,
                      startedAt: o.at, files: 0, openUsage: {}, openDiff: nil, slash: {})
            ScrollView {
                VStack(alignment: .leading, spacing: 14) {
                    // When it was said, in the middle, as over any words of a conversation.
                    Text(Fmt.time.string(from: o.at)).font(.system(size: 12, weight: .medium)).foregroundStyle(Color.csSecondary)
                        .frame(maxWidth: .infinity)
                    words
                    ForEach(Array(route.openingQueue.enumerated()), id: \.offset) { i, t in later(t, last: i == route.openingQueue.count - 1) }
                    if let f = route.openingFail { fail(f) } else { opening }
                }
                .padding(.horizontal, 22).padding(.top, 14).padding(.bottom, 22)
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            // The message box, as on a task's own page; one started from a suggestion has none (no task to say it to).
            if !o.daily { box.padding(.horizontal, 14).padding(.bottom, 14) }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .cardBox(radius: 22)
        .animation(Motion.move, value: route.openingFail)
        .onAppear { NewTaskFollow.check(route, store.ui, store: store) }
    }

    /// Words written while it opens: there at once; under the last of them, what they wait for.
    private func later(_ t: String, last: Bool) -> some View {
        VStack(alignment: .trailing, spacing: 5) {
            Text(verbatim: t).font(.system(size: 15)).lineSpacing(2.5).textSelection(.enabled)
                .padding(.horizontal, 14).padding(.vertical, 9)
                .background(RoundedRectangle(cornerRadius: 17, style: .continuous).fill(Color.csMine))
                .fixedSize(horizontal: false, vertical: true)
            if last {
                Text(L(route.openingFail == nil ? "new.openingQueued" : "new.openingNotSent")).font(.system(size: 12))
                    .foregroundStyle(route.openingFail == nil ? Color.csSecondary : Color.csRedText)
            }
        }
        .padding(.leading, 50)
        .frame(maxWidth: .infinity, alignment: .trailing)
    }

    /// The message box while it opens: the same parts as a task's own (`Composer`). Words go in the queue; the plus
    /// says files wait for the task; the model and effort are the ones picked on the new task page, not to be changed
    /// yet; the round button sends when there are words, else it is “Stop”: this task is not opened.
    private var box: some View {
        let words = !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        let takes = NewTaskFollow.takesMore(route)
        let models = store.ui.mini.computer.models ?? []
        let model = route.newForm.model.flatMap { m in models.first { $0.id == m || $0.model == m }?.label ?? m }
        return VStack(alignment: .leading, spacing: 8) {
            WriteArea(text: $text, label: L("composer.label"), focused: $focused, send: { say() }, low: true)
            HStack(spacing: 6) {
                PlusButton(help: L("new.openingLater")) {}.disabled(true)
                Spacer(minLength: 0)
                if let model {
                    Text(verbatim: [model, route.newForm.effort.map { L("model.e_" + $0) }].compactMap { $0 }.joined(separator: "  "))
                        .font(.system(size: 12)).foregroundStyle(Color.csSecondary).lineLimit(1).help(L("new.openingLater"))
                }
                if !words, takes {
                    Button { NewTaskFollow.giveUp(route) } label: { RoundGlyph(symbol: "stop.fill", size: 13, fg: .csSoftText, bg: .csSoft) }
                        .buttonStyle(.plain).accessibilityLabel(L("composer.stop")).help(L("new.openingStopHelp"))
                } else {
                    Button { say() } label: {
                        RoundGlyph(symbol: "arrow.up", size: 16, fg: words && takes ? .csDarkText : .csFaint, bg: words && takes ? .csOrange : .csChip)
                    }
                    .buttonStyle(.plain).disabled(!words || !takes)
                    .accessibilityLabel(L("bar.send")).help(L("bar.send"))
                }
            }
        }
        .modifier(WriteBoxLook())
        .onTapGesture { focused = true }
    }

    private func say() {
        let t = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !t.isEmpty, NewTaskFollow.takesMore(route) else { return }
        text = ""
        route.openingQueue.append(t)
    }

    /// The words as sent, on the right as a task's own, the pictures under them.
    private var words: some View {
        VStack(alignment: .trailing, spacing: 6) {
            Text(verbatim: o.text).font(.system(size: 15)).lineSpacing(2.5).textSelection(.enabled)
                .padding(.horizontal, 14).padding(.vertical, 9)
                .background(RoundedRectangle(cornerRadius: 17, style: .continuous).fill(Color.csMine))
                .fixedSize(horizontal: false, vertical: true)
            ForEach(o.files, id: \.self) { u in
                if Picked.isPicture(u), let img = NSImage(contentsOf: u) {
                    Image(nsImage: img).resizable().scaledToFit().frame(maxWidth: 220, maxHeight: 220)
                        .clipShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
                } else {
                    FileChip(name: u.lastPathComponent)
                }
            }
        }
        .padding(.leading, 50)
        .frame(maxWidth: .infinity, alignment: .trailing)
    }

    /// “Working” appears the moment send is pressed (“Starting this task on the computer” is no longer said on its own): the line
    /// of a task at work, its time from the press; twenty seconds on, grey with the wheel still, “The computer is still opening this task”; a minute
    /// on, as before, red that it may be stuck.
    private var opening: some View {
        TimelineView(.periodic(from: .now, by: 1)) { tl in
            let waited = tl.date.timeIntervalSince(o.at)
            let slow = waited > 60
            let stuck = waited >= EarlyRun.slowAfter
            HStack(spacing: 8) {
                if slow {
                    EmptyView()
                } else if stuck {
                    Circle().trim(from: 0.08, to: 0.78).stroke(Color.csSecondary, style: StrokeStyle(lineWidth: 1.9, lineCap: .round))
                        .frame(width: 13, height: 13).frame(width: 16, height: 18).accessibilityHidden(true)
                } else {
                    RunWheel(size: 13).frame(width: 16, height: 18)
                }
                Text(slow ? L("new.openingSlow") : stuck ? L("early.open") : L("beat.thinking %@", Dur.clock(max(0, waited))))
                    .font(.system(size: 14, weight: slow || stuck ? .regular : .semibold))
                    .foregroundStyle(slow ? Color.csRedText : stuck ? Color.csSecondary : Color.csRunText)
                    .monospacedDigit().fixedSize(horizontal: false, vertical: true)
            }
            .accessibilityElement(children: .combine)
        }
    }

    private func fail(_ f: OpeningFail) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            Text(L("new.failTitle")).font(.system(size: 15, weight: .bold)).foregroundStyle(Color.csRedText)
            Text(f.why).font(.system(size: 13)).foregroundStyle(Color.csSecondary).fixedSize(horizontal: false, vertical: true)
            HStack(spacing: 8) {
                Button(L("new.backToEdit")) { NewTaskFollow.backToEdit(route) }.buttonStyle(PillStyle(kind: .primary, height: 34, font: 13))
                if let path = f.untrusted {
                    Button(L("new.openTerminal")) { NewTaskPage.openTerminal(path) }.buttonStyle(PillStyle(kind: .gray, height: 34, font: 13))
                }
            }
            Text(L("new.keptAll")).font(.system(size: 12)).foregroundStyle(Color.csSecondary)
        }
        .padding(16)
        .background(RoundedRectangle(cornerRadius: 16, style: .continuous).fill(Color.csInset))
        .transition(.opacity)
    }
}
