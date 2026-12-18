// "Tasks": one list of this computer's tasks,
// those at work on top and keeping their places, the rest the latest first, or by project; a task that can't be in a terminal opens over it. Also the message box of a task, the page with
// its changes and what can be set for it.
// One button picks the arrangement (By time, By project, By status); by time, pinned ones are on top, then "Today", "Yesterday", "Earlier"
// as grey small headings; by status there are four groups: "Needs input", "Unread", "Working", "Other".

import AppKit
import SwiftUI

struct TasksPage: View {
    let store: StateStore
    let route: MainRoute
    /// `list` (By time), `state` (By status), `projects`, `project:<name>`, `hidden` / `hidden:<name>` (the ignored ones, all or one
    /// project's), `stuck` (Saved, one step left for you, from Home's "All").
    @State private var view = "list"
    /// Where `repeat:<key>` (the runs of what runs by itself) goes back to.
    @State private var repeatFrom = "list"
    /// Which arrangement "ignored ones" returns to (by time or by status).
    @State private var hiddenFrom = "list"
    /// How many are drawn; "Show N more" adds as many again (some have over 800 tasks).
    @State private var limit = Self.page
    private static let page = 30
    @State private var query = ""
    @FocusState private var searching: Bool
    /// The changes page is open on the right: its own back takes ⌘[ (the deepest level goes first).
    @State private var diffOpen = false
    @State private var still = StillList()
    @State private var hold = Hold()
    @State private var held = Held()

    var body: some View {
        // Only the parts this page shows.
        let live = store.view([.shell, .cards, .tasks, .computer, .projects, .setup])
        let s = held.state(live, hold)
        TimelineView(Seen.every30(Seen.shared.main)) { tl in
            let project = projectName
            let m = TasksModel(s, now: tl.date, project: project, keep: store.mergeKeeps)
            // One column; a task that can't be in a terminal opens over it.
            let sel = route.task ?? Terminals.shared.shown
            let over = route.task.flatMap { Terminals.shared.has($0) || Terminals.shared.expected == $0 ? nil : $0 }
            LeftDetail(open: over != nil, task: over, back: { route.task = nil }) {
                VStack(spacing: 10) {
                    SearchField(text: $query, focus: $searching)
                    ScrollViewReader { proxy in
                        ScrollView {
                            if !query.trimmingCharacters(in: .whitespaces).isEmpty {
                                SearchResults(query: query, results: Search.find(query, in: s), cards: s.mini.cards) { t in
                                    query = ""; route.task = t.id
                                }
                            } else {
                                // Each level a list of its own: one does not turn into the other.
                                middle(m, project: project, sel: sel).padding(.bottom, 10).id(view)
                            }
                        }
                        // The picked one in view: on opening and on each level.
                        .onAppear { if let sel { DispatchQueue.main.async { proxy.scrollTo(sel) } } }
                        .onChange(of: view) { _, _ in
                            limit = Self.page
                            if let sel { DispatchQueue.main.async { withAnimation(Motion.move) { proxy.scrollTo(sel) } } }
                        }
                    }
                }
            } detail: {
                right(s, over)
            }
            .environment(\.hold, hold)
            .onChange(of: hold.on) { _, _ in held.take(s, hold) }
        }
        .background { Button("") { searching = true }.keyboardShortcut("f", modifiers: .command).hidden() }
        .onPreferenceChange(DiffOpenKey.self) { diffOpen = $0 }
        .onChange(of: route.task, initial: true) { _, t in if let t { TerminalDock.shared.open(t) } }
        .onAppear {
            if let v = Arg.value("-CouchShipTasksView") { view = v }
            if let v = route.tasksView { view = v; route.tasksView = nil }
            DispatchQueue.main.async { searching = false }   // no focus grab on opening
        }
    }

    /// The project a level is about: `project:<name>` and `hidden:<name>`.
    private var projectName: String? {
        if view.hasPrefix("project:") { return String(view.dropFirst(8)) }
        if view.hasPrefix("hidden:") { return String(view.dropFirst(7)) }
        return nil
    }

    private var isHiddenLevel: Bool { view == "hidden" || view.hasPrefix("hidden:") }

    /// Ignored, or back in the lists (`task.hide`, 2026-12-03): only out of the lists.
    private func hide(_ id: String, _ hidden: Bool) {
        store.act(["type": "hideTask", "task_id": id, "hidden": hidden])
    }

    /// A whole project out of the lists, or back (`project.archive`, 2026-12-03).
    private func archive(_ project: String, _ on: Bool) {
        store.act(["type": "archiveProject", "project": project, "archived": on])
    }

    private func open(_ t: TaskItem) { route.task = t.id }

    /// A small quiet button (Put back, Undo).
    private func back(_ label: String, _ act: @escaping () -> Void) -> some View {
        Button(label, action: act).buttonStyle(PillStyle(kind: .mild, height: 30, font: 13, hPad: 14)).fixedSize()
    }

    @ViewBuilder private func middle(_ m: TasksModel, project: String?, sel: String?) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            switch view {
            case _ where isHiddenLevel:
                bar(L("tasks.hiddenTitle")) { view = project.map { "project:" + $0 } ?? hiddenFrom }
                note(L("tasks.hiddenNote"))
                LazyVStack(alignment: .leading, spacing: 8) {
                    ForEach(m.hidden) { t in
                        let l = m.state(t).line
                        ListRow(project: project == nil ? t.project : nil, time: Fmt.corner(t.startedAt), dot: .off, pinned: t.pinned, title: t.title, line: StateLine(tag: l.tag, text: l.text), from: t) {
                            back(L("btn.back")) { hide(t.id, false) }
                        }
                        .clickCard(picked: sel == t.id) { Terminals.shared.go(t.id) { open(t) } }
                        .contextMenu { Button(L("btn.open")) { open(t) }; Button(L("tasks.unhide")) { hide(t.id, false) } }
                        .id(t.id)
                    }
                }
            case _ where view.hasPrefix("repeat:"): runs(m)
            case "projects": projects(m)
            case "stuck":
                bar(L(m.halfway.allSatisfy { store.mergeKeeps.contains($0.id) || Halfway($0) == .merge } ? "home.toMerge" : "tasks.halfway")) { route.go("decide") }
                list(m.halfway, m, sel: sel)
            default:
                if let project {
                    // one orange way in is enough (the rail's "＋").
                    PageBar(title: Fmt.project(project), key: !diffOpen, back: { view = "projects" }) {
                        Button(L("rail.newTask")) { newTask(in: project) }
                            .buttonStyle(PillStyle(kind: .white, height: 32, font: 13)).fixedSize().help(L("tasks.newInProject %@", Fmt.project(project)))
                    }
                    .help(project)
                    if m.isArchived(project) {
                        HStack(spacing: 10) {
                            Text(L("tasks.archivedHere")).font(.system(size: 13)).foregroundStyle(Color.csBody)
                                .fixedSize(horizontal: false, vertical: true)
                            Spacer(minLength: 0)
                            back(L("tasks.unhide")) { archive(project, false) }
                        }
                        .padding(.horizontal, 16).padding(.vertical, 10).cardBox()
                    }
                } else {
                    titleRow
                }
                // By time (also inside one project) there are pins and date headings; by status four groups
                if m.all.isEmpty { empty } else { list(m.rows, m, sel: sel, by: view == "state" && project == nil ? .state : .time) }
                if let project, !m.all.isEmpty, !m.isArchived(project) {
                    VStack(spacing: 6) {
                        Button(L("tasks.archive")) { archive(project, true); view = "projects" }
                            .buttonStyle(PillStyle(kind: .mild, height: 36, font: 14))
                        Text(L("tasks.archiveNote")).font(.system(size: 12)).foregroundStyle(Color.csSecondary)
                            .multilineTextAlignment(.center).fixedSize(horizontal: false, vertical: true)
                    }
                    .padding(.top, 6)
                }
            }
        }
    }

    /// "Tasks" and how it is arranged, in one line: the one button says which way it is now and opens the system's menu to
    /// pick "By time", "By project", "By status" (it used to be a "By project" button).
    private var titleRow: some View {
        HStack(alignment: .center) {
            Text(L("rail.tasks")).font(.system(size: 20, weight: .bold))
            Spacer()
            TasksViewMenu(view: view) { view = $0 }
        }
        .padding(.horizontal, 8).padding(.top, 8)
    }

    /// The small grey heading in the middle of a list (Pin, Today, Yesterday, Earlier; Needs input, Unread, Working, Other): small, grey, not a big section title.
    private func segmentHead(_ s: TasksModel.Segment, first: Bool) -> some View {
        Text(s.title).font(.system(size: 12, weight: .semibold)).foregroundStyle(Color.csSecondary)
            .padding(.horizontal, 8).padding(.top, first ? 0 : 6)
            .accessibilityAddTraits(.isHeader)
    }

    /// The tasks, a card each, 8 points apart: the first 30, then "Show 30 more"; the way to the
    /// ignored ones last. `by`: how the middle headings are split (`TasksModel.laid`); pinned ones are not bound by "first list 30".
    @ViewBuilder private func list(_ rows: [TaskItem], _ m: TasksModel, sel: String?, by: TasksModel.Arrange = .plain) -> some View {
        let laid = m.laid(rows, by: by, limit: limit)
        let left = laid.left, shown = laid.shown
        VStack(alignment: .leading, spacing: 8) {
            ForEach(shown, id: \.task.id) { x in
                if let h = x.head { segmentHead(h, first: x.task.id == shown.first?.task.id) }
                // By time: the corner says when it last began to work, the order it is in
                row(x.task, m, sel: sel, latest: by == .time).stillRow(x.task.id).id(x.task.id).transition(Motion.appear)
            }
            if left > 0 {
                QuietLine(text: L("tasks.showMore %lld", min(Self.page, left)) + "  " + L("tasks.older %lld", left), open: false) { limit += Self.page }
            }
            if !m.hidden.isEmpty, view != "stuck" {
                QuietLine(text: L("tasks.hiddenRow %lld", m.hidden.count)) {
                    if projectName == nil { hiddenFrom = view }
                    view = projectName.map { "hidden:" + $0 } ?? "hidden"
                }
            }
        }
        .stillList(still, looks: shown.map(\.task.id))
        if rows.isEmpty {
            Text(L(view == "stuck" ? "tasks.stuckEmpty" : "tasks.nothingListed")).font(.system(size: 13)).foregroundStyle(Color.csSecondary).padding(.horizontal, 8)
        }
    }

    @ViewBuilder private func row(_ t: TaskItem, _ m: TasksModel, sel: String?, latest: Bool = false) -> some View {
        TaskListCard(t: t, m: m, store: store, bare: projectName != nil, picked: sel == t.id, pins: true, latest: latest, open: { route.task = $0 }, openRuns: { key in
            repeatFrom = view
            view = "repeat:" + key
        }, hide: { hide(t.id, true) })
    }

    /// The runs of what runs by itself: a card a day, a line a run (over six hundred a week): when it was started, how it
    /// stands, what it cost.
    @ViewBuilder private func runs(_ m: TasksModel) -> some View {
        let runs = m.runs(String(view.dropFirst(7)))
        let days = runs.prefix(limit).reduce(into: [(day: String, runs: [TaskItem])]()) { out, t in
            let d = Fmt.day(TasksModel.at(t))
            if out.last?.day == d { out[out.count - 1].runs.append(t) } else { out.append((d, [t])) }
        }
        bar(runs.first?.title ?? "", small: runs.first.map { [Fmt.project($0.project), m.repeatLine(runs).line.words].joined(separator: "  ") }) { view = repeatFrom }
        ForEach(days, id: \.day) { d in
            ListHead(title: d.day)
            linedGroup(d.runs) { t in
                Button { Terminals.shared.go(t.id) { open(t) } } label: {
                    HStack(alignment: .firstTextBaseline, spacing: 12) {
                        Text(Fmt.time.string(from: t.startedAt ?? TasksModel.at(t))).font(.system(size: 14, weight: .semibold)).monospacedDigit().fixedSize()
                        m.state(t).line.styled.font(.system(size: 13)).lineLimit(1).frame(maxWidth: .infinity, alignment: .leading)
                        if let x = t.usageMoney ?? t.usageShort { Text(x).font(.system(size: 13, weight: .semibold)).monospacedDigit().foregroundStyle(Color.csBody).fixedSize() }
                    }
                    .padding(.horizontal, 16).padding(.vertical, 11).contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .id(t.id)
            }
        }
        if runs.count > limit {
            QuietLine(text: L("tasks.showMore %lld", min(Self.page, runs.count - limit)) + "  " + L("tasks.older %lld", runs.count - limit), open: false) { limit += Self.page }
        }
    }

    private var empty: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text(L("tasks.empty")).font(.system(size: 17, weight: .bold))
            Text(L("tasks.emptySmall")).font(.system(size: 13)).foregroundStyle(Color.csBody).fixedSize(horizontal: false, vertical: true)
            Button(L("quiet.newTask")) { route.go("new") }.buttonStyle(PillStyle(kind: .primary, height: 40, font: 14))
        }
        .padding(16).cardBox()
    }

    @ViewBuilder private func projects(_ m: TasksModel) -> some View {
        let p = m.projects
        // Same level as "By time", "By status": one heading row, the button says "By project" (it used to be a first level with a back button)
        titleRow
        if !p.recent.isEmpty { ListHead(title: L("tasks.recentProjects")); linedGroup(p.recent) { projectRow($0, m) } }
        if !p.quiet.isEmpty { ListHead(title: L("tasks.quietProjects")); linedGroup(p.quiet) { projectRow($0, m) } }
        if !p.archived.isEmpty {
            ListHead(title: L("tasks.archivedProjects"))
            linedGroup(p.archived) { r in
                HStack(spacing: 8) {
                    projectRow(r, m)
                    back(L("btn.back")) { archive(r.name, false) }.padding(.trailing, 14)
                }
            }
            note(L("tasks.archiveNote"))
        }
        note(L("tasks.byProjectSmall"))
    }

    private func projectRow(_ r: TaskProjectRow, _ m: TasksModel) -> some View {
        // the counts that are 0 are not written.
        let half = r.halfway > 0 ? L("tasks.projectHalfway %lld", r.halfway) : nil
        let rest = r.doing > 0 ? L("tasks.projectDoing %lld", r.doing) : half == nil && r.merged > 0 ? L("tasks.projectMerged %lld", r.merged) : nil
        return Button { view = "project:" + r.name } label: {
            HStack(spacing: 12) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(Fmt.project(r.name)).font(.system(size: 15, weight: .semibold)).help(r.name)
                    if half != nil || rest != nil {
                        (half.map { h in Text("\(Text(h).fontWeight(.semibold).foregroundStyle(Color.csOrangeText))\(Text(verbatim: rest.map { "  " + $0 } ?? ""))") } ?? Text(rest ?? ""))
                            .font(.system(size: 13)).foregroundStyle(Color.csSecondary)
                    }
                }
                Spacer(minLength: 8)
                Text(Fmt.when(r.last) ?? "").font(.system(size: 12)).foregroundStyle(Color.csSecondary).fixedSize()
                RowChevron()
            }
            .padding(.horizontal, 16).padding(.vertical, 11).contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .contextMenu { Button(L(r.archived ? "tasks.unhide" : "tasks.archive")) { archive(r.name, !r.archived) } }
    }

    /// The new task page with this project picked (the project's folder when this computer knows it).
    private func newTask(in name: String) {
        let id = store.ui.mini.projects.first { $0.name == name && $0.exists }?.id
        route.draft = NewTaskDraft(text: "", project: id)
        route.go("new")
    }

    /// The top line of a level below the list; ⌘[ goes back too unless the changes page is open.
    private func bar(_ title: String, small: String? = nil, _ back: @escaping () -> Void) -> some View {
        PageBar(title: title, small: small, key: !diffOpen, back: back)
    }

    private func note(_ t: String) -> some View {
        Text(t).font(.system(size: 12)).foregroundStyle(Color.csSecondary).fixedSize(horizontal: false, vertical: true).padding(.horizontal, 8)
    }

    /// Rows that are not tasks of their own (projects, the runs of one thing): one white card, a hairline between them.
    private func linedGroup<T: Identifiable, V: View>(_ items: [T], @ViewBuilder _ row: @escaping (T) -> V) -> some View {
        LazyVStack(spacing: 0) {
            ForEach(items) { x in
                row(x)
                if x.id != items.last?.id { Rectangle().fill(Color.csLine).frame(height: 1).padding(.leading, 16) }
            }
        }
        .cardBox().clipShape(RoundedRectangle(cornerRadius: 20, style: .continuous))
    }

    @ViewBuilder private func right(_ s: UIState, _ id: String?) -> some View {
        if let id, route.taskHint?.id == id, !s.mini.tasks.contains(where: { $0.id == id }), Self.cleared(s, id) {
            // Opened from "What you did" and the computer no longer has it: say so, back to that list.
            ClearedTask(name: route.taskHint?.id == id ? route.taskHint?.name : nil) {
                route.go("today")
            }
            .onAppear { route.goneTasks.insert(id) }
        } else if let id {
            // A task no longer in the list (opened from "What you did") has no window to write to.
            let listed = s.mini.tasks.contains { $0.id == id }
            let hint = route.taskHint?.id == id ? route.taskHint.map { ($0.name, $0.project) } : nil
            TaskDetailView(store: store, taskId: id, card: DecideModel.shown(id, s), hint: hint, openUsage: { route.openUsage(id) }, openBackground: { route.openBackground($0) },
                           bottom: listed ? AnyView(Composer(store: store, taskId: id)) : nil)
                .id(id)
        }
    }

    /// The computer answered for a task with nothing: no window, no detail kept, no folder (its
    /// record was cleared by "Work log" keeping fewer days).
    static func cleared(_ s: UIState, _ id: String) -> Bool {
        let (d, diff) = s.detail(for: id)
        guard let d else { return false }
        return TaskDetailView.blank(d, diff) && d.startedAt == nil
    }
}

/// A task opened from "What you did" that the computer no longer has: one grey line and "Back" to the list.
struct ClearedTask: View {
    let name: String?
    let back: () -> Void
    var body: some View {
        VStack(spacing: 12) {
            if let name, !name.isEmpty {
                Text(verbatim: name).font(.system(size: 16, weight: .bold)).multilineTextAlignment(.center)
                    .fixedSize(horizontal: false, vertical: true)
            }
            Text(L("recap.gone")).font(.system(size: 13)).foregroundStyle(Color.csSecondary).multilineTextAlignment(.center)
                .fixedSize(horizontal: false, vertical: true)
            Button(L("mini.back"), action: back).buttonStyle(PillStyle(kind: .gray, height: 36, font: 14)).fixedSize()
        }
        .padding(40).frame(maxWidth: 420).frame(maxWidth: .infinity, maxHeight: .infinity)
    }
}

/// The composer's round button's face.
struct RoundGlyph: View {
    let symbol: String
    let size: CGFloat
    let fg: Color
    let bg: Color
    var weight: Font.Weight = .bold
    @Environment(\.miniType) private var mini
    var body: some View {
        let d = WriteSize.of(mini).round
        Image(systemName: symbol).font(.system(size: size, weight: weight)).foregroundStyle(fg)
            .frame(width: d, height: d).background(Circle().fill(bg)).contentShape(Circle())
    }
}

/// Bumped by "Slash command": the task's message box starts with "/".
extension EnvironmentValues { @Entry var slash = 0 }

/// The composer:
/// "+" to put a file in, the text, "Send" when there is text, else "Stopped" while it runs. What was said stands in the
/// conversation at once with how far it got under it (Outbox); here, over the box, only the
/// tick once the window took it, and what to do when its window stopped or is closed. No words in the box before
/// anything is written; VoiceOver still says what it is.
struct Composer: View {
    let store: StateStore
    let taskId: String
    @State private var text = ""
    /// Pictures and files beside the words: they go with them, when "Send" is pressed.
    @State private var files: [URL] = []
    @State private var badFile: String?
    /// The window took the last thing said: "✓ The window got it" for a few seconds.
    @State private var tookAt: Date?
    /// "Stopped" sent: turning till the core says how it went; 30 s without word (or the computer not reached) is
    /// "Not stopped" (slow is not lost).
    @State private var stopSent: (id: String?, at: Date)?
    @State private var stopOverdue = false
    /// A model or effort change sent: turning beside the model till applied, a tick for a moment.
    @State private var modelSent: (id: String, at: Date)?
    @State private var modelDoneAt: Date?
    @FocusState private var focused: Bool
    @Environment(\.slash) private var slash
    /// Leading @: who the screen said it was sent to, who was clicked from the list, the words in the box when it stopped
    @State private var mark = PeopleAt.Mark()
    /// Which matter it hangs on: if never clicked, the latest sent out (nil); clicked "Not about a task" it is ""
    @State private var hang: String?

    /// The window's people as names, my contacts, and whether they are read: what an @ is for.
    private func atContext(_ task: TaskItem?) -> (names: [PeopleAt.Name], known: [PeopleAt.Name]?, roster: PeopleAt.Roster) {
        let p = PeopleState(store.people)
        guard p.ready, let task else { return ([], [], .ready) }
        let name = TaskPeopleNames.of(p)
        let known = p.contacts.filter { !$0.gone }.map { PeopleAt.Name(peer: $0.id, name: $0.shown) }
        return (task.people.filter { p.person($0.peer) != nil }.map { PeopleAt.Name(peer: $0.peer, name: name($0.peer)) }, known, .ready)
    }

    var body: some View {
        let s = store.ui
        let task = s.mini.tasks.first { $0.id == taskId }
        let last = Outbox.shared.last(taskId)
        let outcome = last?.msgId.flatMap { Said.outcome(of: $0, in: s) }
        let ac = atContext(task)
        let at = PeopleAt.readAt(text, ac.names, picked: mark.picked)
        let toPerson: Bool = { if case .to = at { true } else { false } }()
        let held = mark.held == text && !text.isEmpty ? PeopleAt.route(text, names: ac.names, roster: ac.roster, known: ac.known, mark: mark, files: !files.isEmpty) : nil
        VStack(alignment: .leading, spacing: 8) {
            if let n = TaskPeopleBook.shared.note, n.task == taskId, Date().timeIntervalSince(n.at) < 3 {
                Text(n.text).font(.system(size: 12)).foregroundStyle(Color.csSecondary).transition(.opacity)
            }
            if PeopleAt.hasAt(text), !ac.names.isEmpty || held != nil {
                let peer: String? = { if case let .to(p, _, _, _) = at { p } else { nil } }()
                let v = TaskPeopleBook.shared.views[taskId] ?? TaskPeopleView()
                let ms = peer.map { TaskCards.matters(v, peer: $0) } ?? []
                AtBar(at: at, route: held, people: PeopleState(store.people), matters: ms,
                      hung: hang == nil ? ms.first?.askId : (hang == "" ? nil : hang),
                      pick: { n in
                          text = PeopleAt.fillAt(text, n.name)
                          mark.picked = n.peer
                          focused = true
                      },
                      hang: { hang = $0 ?? "" },
                      toClaude: toClaude)
            }
            feedback(outcome, last: last)
            if let st = stopSent, task?.busy == true,
               stopOverdue || st.id.flatMap({ Said.outcome(of: $0, in: s) }) == "failed" {
                Text(L("composer.stopFailed")).font(.system(size: 12, weight: .semibold)).foregroundStyle(Color.csRedText)
                    .transition(.opacity)
            }
            // One box, as Claude's own composer and a new task's: the words over its
            // whole width, one line until more is written; its small buttons along the bottom, sending or
            // stopping always in the same round place at the right. What was used is under the task's name.
            // "/" typed: Claude Code's commands pop up over the words, a click writes one in.
            // Not for a window stopped on the computer: commands don't run there either.
            if task?.window != "stopped", let m = Slash.matches(text, s.mini.computer.commands) {
                SlashList(rows: m.rows, more: m.more) { name in text = Slash.fill(name); focused = true }
            }
            WriteArea(text: $text, label: L("composer.label"), focused: $focused, send: { send() }, low: true, paste: { take($0) })
            if !files.isEmpty { PickedFiles(files: $files) }
            if let badFile {
                Text(badFile).font(.system(size: 12, weight: .semibold)).foregroundStyle(Color.csRedText)
                    .fixedSize(horizontal: false, vertical: true).padding(.horizontal, 5).transition(.opacity)
            }
            HStack(spacing: 6) {
                PlusButton(help: L("composer.attachHelp")) { pickFile() }
                Spacer(minLength: 0)
                // Model and effort beside the round button; not while it goes to a person (no big model where people talk to people).
                if !toPerson, let models = s.mini.computer.models, !models.isEmpty, let task {
                    modelStatus(s)
                    // The same small menu as a new task's, without "Default".
                    ModelMenu(models: models, model: task.model.flatMap { tm in models.first { $0.model == tm }?.id } ?? task.model,
                              effort: (task.modelLabel ?? task.model) == nil ? nil : task.effort,
                              label: ModelName.label(task.modelLabel, model: task.model),
                              note: task.modelWindowDiffers ? L("model.windowDiffers") : nil) { m, e in
                        var a: [String: Any] = ["type": "setModel", "task_id": task.id]
                        if let m { a["model"] = m }
                        if let e { a["effort"] = e }
                        setModel(a)
                    }
                }
                roundButton(s, task)
            }
        }
        .modifier(WriteBoxLook())
        .onTapGesture { focused = true }
        .onDrop(of: [.fileURL], isTargeted: nil) { items in
            for i in items { _ = i.loadObject(ofClass: URL.self) { u, _ in if let u { Task { @MainActor in take([u]) } } } }
            return true
        }
        // Written halfway: still here after looking at something else.
        .onAppear {
            // Screenshots: what is typed in the box (scripts/scenarios_taskpeople.py), over what was kept.
            if let d = Arg.value("-CouchShipComposerText") { text = d }
            if text.isEmpty, let d = Drafts.shared.task[taskId] { text = d }
            if files.isEmpty, let f = Drafts.shared.files[taskId] { files = f }
        }
        .onChange(of: text) { _, t in
            Drafts.shared.task[taskId] = t.isEmpty ? nil : t
            let ac = atContext(store.ui.mini.tasks.first { $0.id == taskId })
            let next = PeopleAt.nextMark(mark, t, PeopleAt.readAt(t, ac.names, picked: mark.picked))
            if next != mark { mark = next }
            if !PeopleAt.hasAt(t) { hang = nil }
        }
        .onChange(of: TaskPeopleBook.shared.focusTick) { _, _ in focused = true }
        .onChange(of: files) { _, f in Drafts.shared.files[taskId] = f.isEmpty ? nil : f }
        .animation(Motion.move, value: files)
        .animation(Motion.move, value: badFile)
        // "Slash command" in the menu: written here, to be finished and sent.
        .onChange(of: slash) { _, _ in text = "/"; focused = true }
        .task(id: stopSent?.at) {
            stopOverdue = stopSent?.id == nil && stopSent != nil
            guard stopSent != nil, !stopOverdue else { return }
            try? await Task.sleep(for: .seconds(Receipt.lostAfter + 0.1))
            if !Task.isCancelled { stopOverdue = true }
        }
        .task(id: tookAt) {
            guard tookAt != nil else { return }
            try? await Task.sleep(for: .seconds(Outbox.tick))
            if !Task.isCancelled { withAnimation(Motion.move) { tookAt = nil } }
        }
        .onChange(of: outcome) { _, o in
            if o == "delivered" || o == "saved" { withAnimation(Motion.move) { tookAt = Date() } }
            // The window was put away: brought back at once to carry on, not asked first.
            if o == "window_closed", let last {
                Outbox.shared.drop(taskId, last.id)
                say(last.text, files: last.files, resume: true)
            }
        }
        .animation(Motion.move, value: outcome)
    }

    /// The round button: sends when there are words (or files), else stops what runs; nothing to do, it rests.
    @ViewBuilder private func roundButton(_ s: UIState, _ task: TaskItem?) -> some View {
        let words = !files.isEmpty || !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        if !words, let st = stopSent, st.id.flatMap({ Said.outcome(of: $0, in: s) }) == nil, !stopOverdue {
            Spinner().frame(width: WriteSize.main.round, height: WriteSize.main.round).background(Circle().fill(Color.csSoft))
                .accessibilityLabel(L("mini.stopping")).help(L("mini.stopping"))
        } else if !words, task?.busy == true || EarlyRun.of(taskId, ui: s) != nil {   // the stop from the press
            Button { stop() } label: { RoundGlyph(symbol: "stop.fill", size: 13, fg: .csSoftText, bg: .csSoft) }
                .buttonStyle(.plain)
                .accessibilityLabel(L("composer.stop")).help(L("composer.stopHelp"))   // what stops and what stays
                .shakeOnFail(stopOverdue ? 1 : 0)
        } else {
            Button { send() } label: {
                RoundGlyph(symbol: "arrow.up", size: 16, fg: words ? .csDarkText : .csFaint, bg: words ? .csOrange : .csChip)
            }
            .buttonStyle(.plain).disabled(!words)
            .accessibilityLabel(L("bar.send")).help(L("bar.send"))
        }
    }

    /// Beside the model: changing it (turning), changed (a tick for a moment), or not changed (red).
    @ViewBuilder private func modelStatus(_ s: UIState) -> some View {
        let o = modelSent.flatMap { Said.outcome(of: $0.id, in: s) }
        Group {
            if let m = modelSent, o == nil, Date().timeIntervalSince(m.at) < 5 {
                HStack(spacing: 5) { Spinner(size: .mini); Text(L("model.changing")) }
                    .foregroundStyle(Color.csSecondary)
            } else if modelDoneAt != nil {
                HStack(spacing: 4) { Image(systemName: "checkmark").font(.system(size: 10, weight: .bold)); Text(L("model.changed")) }
                    .foregroundStyle(Color.csOkFg)
            } else if modelSent != nil, o != "applied" {
                Text(L("model.notChanged")).foregroundStyle(Color.csRedText)
            }
        }
        .font(.system(size: 12, weight: .semibold))
        .transition(.opacity)
        .animation(Motion.move, value: o)
        .onChange(of: o) { _, now in
            guard now == "applied" else { return }
            modelDoneAt = Date()
            Task {
                try? await Task.sleep(for: .seconds(2))
                withAnimation(Motion.move) { modelDoneAt = nil; modelSent = nil }
            }
        }
    }

    private func setModel(_ a: [String: Any]) {
        Task {
            let body = try? JSONSerialization.data(withJSONObject: a)
            let r = try? await store.client.action(json: body ?? Data())
            withAnimation(Motion.move) { modelSent = ((r?["msg_id"] as? String) ?? UUID().uuidString, Date()) }
        }
    }

    private func stop() {
        // Stopped: the line drawn from the press goes; the stop's own wheel and tick follow.
        Outbox.shared.stopped(taskId)
        Task {
            let body = try? JSONSerialization.data(withJSONObject: ["type": "stop", "task_id": taskId])
            let r = try? await store.client.action(json: body ?? Data())
            stopSent = (r?["msg_id"] as? String, Date())
        }
    }

    /// Over the box: the tick once the window took it; the window stopped (it can't be said from outside) or closed.
    @ViewBuilder private func feedback(_ outcome: String?, last: Outbox.Line?) -> some View {
        if let last {
            switch outcome {
            case "delivered", "saved":
                if tookAt != nil {
                    HStack(spacing: 5) {
                        Image(systemName: "checkmark").font(.system(size: 11, weight: .bold))
                        Text(L("send.delivered"))
                    }
                    .font(.system(size: 12, weight: .semibold)).foregroundStyle(Color.csOkFg)
                    .transition(.opacity)
                }
            case "window_stopped":
                VStack(alignment: .leading, spacing: 6) {
                    Text(L("composer.notSent")).font(.system(size: 12, weight: .bold)).foregroundStyle(Color.csRedText)
                    Text(L("composer.stoppedTitle")).font(.system(size: 14, weight: .bold))
                    Text(L("composer.stoppedBody")).font(.system(size: 12)).foregroundStyle(Color.csSecondary).fixedSize(horizontal: false, vertical: true)
                    Button(L("composer.fork")) { fork(last) }.buttonStyle(PillStyle(kind: .primary, height: 34, font: 13)).fixedSize()
                    Text(L("composer.forkSmall")).font(.system(size: 12)).foregroundStyle(Color.csSecondary)
                }
                .padding(12).frame(maxWidth: .infinity, alignment: .leading)
                .background(RoundedRectangle(cornerRadius: 14, style: .continuous).fill(Color.csIconBg))
            default:
                EmptyView()
            }
        }
    }

    private func send() {
        let t = text.trimmingCharacters(in: .whitespacesAndNewlines)
        let f = files
        guard !t.isEmpty || !f.isEmpty else { return }
        // A sentence for a person goes to them alone, never also to Claude; one that looks meant for someone and
        // is not sure stays here.
        if sendToPerson(t) { return }
        text = ""
        files = []
        badFile = nil
        // The words answer what it asks; files beside them cannot, and go in as said (as on the phone).
        if !t.isEmpty, answerTyped(t) {
            if !f.isEmpty { say("", files: f, resume: false) }
            return
        }
        say(t, files: f, resume: false)
    }

    /// It asks the person right now: what is typed is the answer — a question's own words, a
    /// command not allowed with these words to it instead, a plan sent back with them as the reason. It goes in at
    /// once and the words show in the conversation as said; any other card, or none, and the words are said as usual.
    private func answerTyped(_ t: String) -> Bool {
        guard let c = DecideModel.of(taskId, store.ui), c.sending == nil || c.sending == .unsent else { return false }
        // "Do at your computer" asks nothing: the words go to the window as usual, the card stays.
        if c.atComputer != nil { return false }
        let choices = c.choices ?? []
        var a: [String: Any] = ["type": "answerCard", "card_id": c.id]
        if c.kind == "question", c.parts.count < 2 {
            a["choice"] = "text:\(t)"
        } else if choices.contains("deny") {
            a["choice"] = "deny"; a["reason"] = t
        } else if c.kind == "plan" {
            a["choice"] = "reject"; a["reason"] = t
        } else {
            return false
        }
        store.act(a)
        return true
    }

    /// True when the words were for a person: sent to them, or held here with why.
    private func sendToPerson(_ t: String) -> Bool {
        let task = store.ui.mini.tasks.first { $0.id == taskId }
        let ac = atContext(task)
        switch PeopleAt.route(t, names: ac.names, roster: ac.roster, known: ac.known, mark: mark, files: false) {
        case .claude:
            return false
        case .stop, .held:
            mark.held = text
            return true
        case let .person(peer, _, said):
            let v = TaskPeopleBook.shared.views[taskId] ?? TaskPeopleView()
            let hung = hang == nil ? TaskCards.matters(v, peer: peer).first?.askId : (hang == "" ? nil : hang)
            var a: [String: Any] = ["type": "people.task.say", "task_id": taskId, "project": task?.project ?? "", "peer": peer,
                                    "text": said, "client_id": UUID().uuidString, "ask_id": hung ?? NSNull()]
            // Cleared first: a second press finds nothing to send.
            text = ""
            mark = PeopleAt.Mark()
            hang = nil
            Task {
                let r = await TaskPeopleBook.ask(store, a)
                TaskPeopleBook.shared.forget(taskId)
                if r?["ok"].bool != true {
                    TaskPeopleBook.shared.note = (taskId, L("p.tp.ask.notSaved"), Date())
                    if text.isEmpty { text = t }
                }
            }
            return true
        }
    }

    /// "Give to Claude" beside a held sentence: given to Claude as written, once.
    private func toClaude() {
        let t = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !t.isEmpty, mark.held == text else { return }
        let f = files
        text = ""
        files = []
        mark = PeopleAt.Mark()
        say(t, files: f, resume: false)
    }

    private func say(_ t: String, files: [URL] = [], resume: Bool) {
        // At work as it is sent: it waits for the step under way, nothing drawn ahead.
        let busy = store.ui.mini.tasks.first { $0.id == taskId }.map { $0.busy && !["stopped", "closed", "collapsed"].contains($0.window) } ?? false
        Task { await Outbox.shared.send(store, task: taskId, text: t, files: files, resume: resume, busy: busy) }
    }

    private func fork(_ l: Outbox.Line) {
        Task {
            var a: [String: Any] = ["type": "fork", "task_id": taskId, "text": l.text]
            if !l.files.isEmpty { a["files"] = l.files.map(\.path) }
            let body = try? JSONSerialization.data(withJSONObject: a)
            _ = try? await store.client.action(json: body ?? Data())
            Outbox.shared.drop(taskId, l.id)
        }
    }

    private func pickFile() {
        let p = NSOpenPanel()
        p.allowsMultipleSelection = true
        p.canChooseDirectories = false
        if p.runModal() == .OK { take(p.urls) }
    }

    /// Picked, dropped or pasted: beside the words until they are sent.
    private func take(_ u: [URL]) {
        badFile = Picked.add(u, to: &files)
        focused = true
    }
}

/// The changes page (TDDF): every file, every line; `.env`-like by
/// name only; each file's name comes first and its folder after; the counts say "+86 lines  -4 lines".
struct DiffPage: View {
    let diff: TaskDiff
    /// How many files changed, the number on the task's card (`Where.files`); nil: what it lists.
    var total: Int? = nil
    let close: () -> Void
    var body: some View {
        let add = diff.files.reduce(0) { $0 + $1.add }
        let del = diff.files.reduce(0) { $0 + $1.del }
        let all = total ?? diff.files.count + diff.more
        // Only the first 200 are listed: the rest is the total less those (the total as on the card).
        let unlisted = diff.more > 0 ? max(0, all - diff.files.count) : 0
        ScrollView {
            // Drawn as it scrolls into view (up to 20 000 lines at once).
            LazyVStack(alignment: .leading, spacing: 14) {
                PageBar(title: L("detail.changes"),
                        small: Fmt.flat(L("diff.small %lld", all)) + (Fmt.lines(add: add, del: del).map { "  " + $0 } ?? ""), onCard: true, back: close)
                if unlisted > 0 {
                    Text(L("diff.moreFiles %lld", unlisted)).font(.system(size: 12)).foregroundStyle(Color.csSecondary)
                }
                if !diff.lines && !diff.files.isEmpty && diff.files.allSatisfy({ $0.hunks == nil }) {
                    Text(L("diff.reading")).font(.system(size: 12)).foregroundStyle(Color.csSecondary)
                }
                ForEach(diff.files) { f in
                    VStack(alignment: .leading, spacing: 6) {
                        // The counts under the name when both don't fit whole (6-language sweep: names cut at 940).
                        ViewThatFits(in: .horizontal) {
                            HStack(alignment: .top, spacing: 8) {
                                FileName(path: f.path).fixedSize()
                                if f.new == true { NewFileTag() }
                                Spacer(minLength: 8)
                                if f.hidden != true && f.binary != true { LineCounts(add: f.add, del: f.del).fixedSize() }
                            }
                            VStack(alignment: .leading, spacing: 4) {
                                HStack(alignment: .top, spacing: 8) {
                                    FileName(path: f.path)
                                    if f.new == true { NewFileTag() }
                                }
                                if f.hidden != true && f.binary != true { LineCounts(add: f.add, del: f.del) }
                            }
                            .frame(maxWidth: .infinity, alignment: .leading)
                        }
                        if f.hidden == true {
                            Text(L("diff.hidden")).font(.system(size: 12)).foregroundStyle(Color.csSecondary)
                        } else if f.binary == true {
                            Text(L("detail.binary")).font(.system(size: 12)).foregroundStyle(Color.csSecondary)
                        } else {
                            ForEach(Array((f.hunks ?? []).enumerated()), id: \.offset) { _, h in DiffLines(lines: h.lines) }
                            if f.cut == true { Text(L("diff.cut")).font(.system(size: 12)).foregroundStyle(Color.csSecondary) }
                        }
                    }
                }
            }
            .padding(.horizontal, 16).padding(.top, 10).padding(.bottom, 20)
        }
    }
}

/// Whether the changes page is open in the task detail (for who takes ⌘[).
struct DiffOpenKey: PreferenceKey {
    static let defaultValue = false
    static func reduce(value: inout Bool, nextValue: () -> Bool) { value = value || nextValue() }
}

/// One task of "Tasks"'s list. Home's "Recent tasks" draws the very same (as on "Tasks", not a look of its
/// own): what runs by itself again and again one card opened into its runs, what waits for a step of yours its card with its
/// button, a task checked one with "Undo" for a moment, the rest a card each.
struct TaskListCard: View {
    let t: TaskItem
    let m: TasksModel
    let store: StateStore
    var bare = false
    var picked = false
    /// The right-click menu has "Pin", "Unpin" (the "Tasks" page; Home does not show pins).
    var pins = false
    /// In a list by when each last began to work (Home's "Recent tasks", "Tasks" by time): its corner says that time, not when
    /// it was started.
    var latest = false
    /// Opens a task (by id: a release opens the task it releases).
    let open: (String) -> Void
    /// Opens the runs of what runs by itself (its key).
    let openRuns: (String) -> Void
    let hide: () -> Void

    var body: some View {
        let state = m.state(t)
        // "Mark read": one with a new result can be cleared without opening it; counts at once when clicked (StateStore.act)
        let seen: (() -> Void)? = state.dot == .fresh ? { store.act(["type": "seenTask", "task_id": t.id]) } : nil
        let pin: TaskPin? = pins ? TaskPin(on: t.pinned, act: { store.act(["type": "pinTask", "task_id": t.id, "pinned": !t.pinned]) }) : nil
        if let runs = m.repeats[t.id] {
            // What runs by itself again and again: one card, opened into its runs; no time, no status dot, cannot be pinned.
            let l = m.repeatLine(runs)
            ListRow(project: bare ? nil : t.project, title: t.title, line: l.line, cost: l.cost).clickCard {
                openRuns(TasksModel.repeatKey(t, waiting: []) ?? "")
            }
        } else if let k = store.mergeKeeps.contains(t.id) ? Halfway.merge : Halfway(t) {
            HalfwayRow(task: t, kind: k, store: store, merge: m.merge(t), cost: true, bare: bare, picked: picked, hide: hide, latest: latest) {
                open(k == .release ? store.ui.mini.release(of: t)?.taskId ?? t.id : t.id)
            }
        } else if t.stage == "verified" {
            // "Checked" can be taken back.
            // "Undo" only for 4 seconds after "Checked" here; the clock below draws it away.
            TimelineView(.periodic(from: .now, by: 1)) { _ in
                ListRow(project: bare ? nil : t.project, time: Fmt.corner(latest ? TaskOrder.lastBegan(t) : t.startedAt), dot: state.dot, pinned: t.pinned, title: t.title, line: state.line, cost: CostLine(t), hide: hide, from: t) {
                    if JustVerified.fresh(t.id) {
                        Button(L("tasks.undoVerify")) { store.act(["type": "verify", "task_id": t.id, "undo": true]) }
                            .buttonStyle(PillStyle(kind: .mild, height: 30, font: 13, hPad: 14)).fixedSize()
                            .transition(.opacity)
                    }
                }
                .animation(Motion.removal, value: JustVerified.fresh(t.id))
            }
            .clickCard(picked: picked) { open(t.id) }
            .taskMenu(open: { open(t.id) }, hide: hide, seen: seen, pin: pin, task: t)
        } else {
            WorkRow(task: t, state: state, offline: store.link == .down, cost: true, bare: bare, picked: picked, hide: hide, seen: seen, pin: pin, latest: latest) { open(t.id) }
        }
    }
}

/// How tasks are arranged: one button that says which one it is now; a click pops a system menu to pick "By time", "By project", "By status",
/// with a tick before the current one. Looks like the former white "By project" button.
struct TasksViewMenu: View {
    /// `list`, `projects` or `state`.
    let view: String
    let pick: (String) -> Void
    @State private var hover = false

    nonisolated static let all = ["list", "projects", "state"]
    /// What an arrangement is called; also the text on the button (the current one). An unknown one counts as "By time".
    nonisolated static func name(_ view: String) -> String {
        switch view {
        case "projects": L("tasks.byProject")
        case "state": L("tasks.byState")
        default: L("tasks.byTime")
        }
    }

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: Corner.button, style: .continuous)
        Menu {
            ForEach(Self.all, id: \.self) { v in
                Toggle(Self.name(v), isOn: Binding(get: { view == v }, set: { if $0 { pick(v) } }))
            }
        } label: {
            // One Text, so the chevron stays after the words (as the model's menu, ComposeParts).
            (Text(verbatim: Self.name(view)).font(.system(size: 13, weight: .bold)).foregroundColor(Color.csText)
                + Text(verbatim: " ") + Text(Image(systemName: "chevron.down")).font(.system(size: 9, weight: .bold)).foregroundColor(Color.csSecondary))
                .lineLimit(1).fixedSize()
        }
        .menuStyle(.borderlessButton)
        .menuIndicator(.hidden)
        .fixedSize()
        .padding(.horizontal, 14).frame(height: 30)
        .background(shape.fill(Color.csCard))
        .overlay(shape.fill(Color.black.opacity(hover ? 0.04 : 0)).allowsHitTesting(false))
        .onHover { hover = $0 }
        .animation(Motion.hover, value: hover)
        .help(L("tasks.viewSay"))
        .accessibilityIdentifier("tasksView")
        .accessibilityLabel(L("tasks.viewSay"))
        .accessibilityValue(Self.name(view))
    }
}
