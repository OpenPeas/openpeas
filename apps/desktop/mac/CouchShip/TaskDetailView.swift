// A task's own page, as on the phone:
// opened, it is the conversation, at its end. On top a line that stays: the way back, the task's name, under it the
// project and what it used and cost, "···" with the rest (how it asks, its changes, Slash command, Ignore). Then what was said and
// done; what it does now; its steps and how many files it changed; and, when something waits for the person, that as the
// last card, scrolling with the rest. At the bottom the message box, one line high.

import SwiftUI

/// A task counts as seen once it is put in front of the person (`StateStore.markSeen`, recorded explicitly): this place draws it
/// (`showing`) and the window it is in is in use (the app in front). It is recorded at three moments: when it is put out; while it is out and a new result arrives; when the person comes back to this window after leaving.
/// So a task left open with nobody looking still turns blue, and goes out as soon as the person comes back and looks.
struct SeenWhenShown: ViewModifier {
    let store: StateStore
    /// Which task is put out; nil: no task here.
    let task: String?
    /// This place really draws it (the main window is visible; the terminal is the front tab).
    var showing = true
    @Environment(\.controlActiveState) private var active

    func body(content: Content) -> some View {
        let unseen = task.flatMap { id in store.tasks.first { $0.id == id } }?.unseen == true
        let looked = StateStore.looked(unseen: unseen, showing: showing, active: active != .inactive)
        content.onChange(of: looked ? task : nil, initial: true) { _, id in
            if let id { store.markSeen(id) }
        }
    }
}

struct TaskDetailView: View {
    let store: StateStore
    let taskId: String
    /// The card being decided, if any.
    let card: Card?
    /// The name and project to show when the task is no longer in the task list (opened from
    /// "What you did").
    var hint: (name: String, project: String)? = nil
    /// This task's usage page.
    var openUsage: () -> Void = {}
    /// 「A helper is on it：…」 clicked: "Still running in the background" as a page.
    var openBackground: ((String) -> Void)? = nil
    var bottom: AnyView? = nil
    /// The page it is shown on: "Tasks", or the log page's right side (the
    /// core keeps the log page's records when the task is asked for from there).
    var page: String = "task"
    @State private var showDiff = Arg.has("-CouchShipDiff")   // screenshots
    /// Several questions asked at once, or one that takes several answers: what is ticked.
    @State private var parts = PartsAnswer()
    /// Opening lands at the end, next to the message box; a plan and a long change from their beginning. At the end,
    /// what comes keeps it there. What it last landed on, the viewport's height, where it is.
    @State private var landedFor: String?
    @State private var viewH: CGFloat = 0
    @State private var atBottom = true
    /// The message box's height: the end of the page leaves that much room so nothing is left under it.
    @State private var barH: CGFloat = 0
    /// Something new came in while you were reading further up: "New activity ↓".
    @State private var newBelow = false
    @State private var slash = 0
    /// A follow to the end is already on its way: several changes in a moment move the page once.
    @State private var following = false
    /// Held at the end: from opening (and "New activity") until the person scrolls up. While held,
    /// whatever changes the page's height — the rest of the detail, a picture or a long change drawn later, the lines of a
    /// long change made as they come into view, the message box growing — puts it back at the last message. `endGeo`: the
    /// content's bottom edge and height last time, to tell the person scrolling from the page growing.
    @State private var pinned = true
    @State private var endGeo = EndGeo()
    @State private var sticking = false

    var body: some View {
        let s = store.ui
        let task = s.mini.tasks.first { $0.id == taskId }
        let (detail, diff) = s.detail(for: taskId)
        // Words sent from here, in the conversation at once and until its own copy comes.
        let pending = Outbox.shared.of(taskId)
        let outcomes = Dictionary(pending.compactMap { l in l.msgId.flatMap { id in Said.outcomeWhy(of: id, in: s).map { (id, $0) } } }, uniquingKeysWith: { a, _ in a })
        let outputs = Dictionary(pending.compactMap { l in l.msgId.flatMap { id in Said.output(of: id, in: s).map { (id, $0) } } }, uniquingKeysWith: { a, _ in a })
        let activity = detail.map { d in
            "\(d.commands.count)|\(d.commands.last?.at?.timeIntervalSince1970 ?? 0)|\(d.running.count)|\(d.messages.count)|\(d.messages.last?.text.count ?? 0)|\(d.steps.count)|\(d.steps.last?.at?.timeIntervalSince1970 ?? 0)|\(pending.count)"
        }
        let seeDiff: (() -> Void)? = diff?.files.isEmpty == false ? {
            showDiff = true
            // The lines come only now.
            store.act(["type": "requestDiffLines", "task_id": taskId])
        } : nil
        // Waits in its window's own dialog, with nothing to answer here.
        let inWindow = card == nil ? task.flatMap { $0.inWindow != nil || $0.waitingInWindow ? $0 : nil } : nil
        // Clicking send shows "Working" at once: words just sent and not taken up yet draw the line of a task at
        // work from the press. While they are still under the cards, the line follows them there (and goes back up with
        // them), so it does not jump.
        let early = EarlyRun.of(taskId, ui: s)
        let lastLine = Outbox.shared.last(taskId)
        // With a message box, the line of a task at work is fixed over it, two lines high, not in the conversation
        // (the commands coming and going there made the page grow and shrink). Shown while it is at work, or just sent to.
        // Words not taken in yet stay where they were sent, in the conversation, what Claude says later under them
        // The last sentence of them carries "Send now".
        let unsent = detail.map { d in pending.filter { !Outbox.inConversation($0, d) } } ?? []
        let barOn = bottom != nil && card == nil && inWindow == nil
            && task.map { t in early != nil || NowLines.line(detail, task: t, now: Date()) != nil } == true
        Group {
            if showDiff, let diff {
                DiffPage(diff: diff, total: Where.files(task, listed: diff.files.count + diff.more)) { showDiff = false }.preference(key: DiffOpenKey.self, value: true)
            } else {
                VStack(spacing: 0) {
                    DetailBar(store: store, task: task, name: task?.title ?? hint?.name ?? "", project: task?.project ?? hint?.project ?? "", startedAt: detail?.startedAt ?? task?.startedAt,
                              files: Where.files(task, listed: (diff?.files.count ?? 0) + (diff?.more ?? 0)), openUsage: openUsage, openDiff: seeDiff, slash: { slash += 1 })
                    ZStack(alignment: .bottom) {
                        ScrollViewReader { proxy in
                            ScrollView {
                                VStack(alignment: .leading, spacing: 14) {
                                    // Words sent from here not in the conversation yet stand where they were sent;
                                    // the last turn's checklist, done, folds where it was done.
                                    let oldList = Timeline.stale(task?.checklist, lastTurnAt: task?.lastTurnAt) ? task?.checklist : nil
                                    if let d = detail, !Self.blank(d, nil) || !pending.isEmpty {
                                        TimelineBlock(detail: d, busy: task?.busy ?? false, window: task?.window ?? "", running: CommandsBlock.running(d, task: task),
                                                      pending: unsent, outcomes: outcomes, outputs: outputs, again: { Outbox.shared.again(store, task: taskId, $0) },
                                                      run: { c in Task { await Outbox.shared.run(store, task: taskId, command: c) } },
                                                      beforeInstall: task?.asked == nil, oldList: oldList,
                                                      away: ["closed", "collapsed"].contains(task?.window ?? ""),
                                                      quiet: early != nil ? lastLine?.id : nil, sendNowFor: SendNow.line(unsent),
                                                      sendNow: { l in
                                                          // "Send now": stop what it is on only while these words still wait in the
                                                          // window (the core checks; already in, nothing happens).
                                                          guard let id = l.msgId else { return }
                                                          store.act(["type": "stop", "task_id": taskId, "say_msg_id": id])
                                                      }, people: bottom == nil ? [] : TaskPeopleRows.of(store, task: taskId), peopleStore: store, taskId: taskId).equatable()
                                    }
                                    // In the conversation only without a message box, or to say it stopped.
                                    if let task, card == nil, inWindow == nil, bottom == nil || (early == nil && NowLines.rest(detail, task: task) != nil) {
                                        NowLines(detail: detail, task: task, openBackground: openBackground, early: early)
                                    }
                                    if let task, task.needsReopen {
                                        // where to reopen it, not only that it needs it.
                                        Text(L("tasks.reopen")).font(.system(size: 13)).foregroundStyle(Color.csOrangeText).fixedSize(horizontal: false, vertical: true)
                                    }
                                    if card == nil, detail != nil, Self.blank(detail, diff), pending.isEmpty {
                                        // Just started, nothing yet: say what will be here.
                                        Text(L("detail.emptyYet")).font(.system(size: 14)).foregroundStyle(Color.csSecondary)
                                            .fixedSize(horizontal: false, vertical: true).padding(.top, 6)
                                    }
                                    // With "Saved" or "Ready to release" under it, that it is done is not said twice.
                                    // Waiting for the person nothing moves, its step's wheel neither.
                                    StepsCard(list: oldList == nil ? task?.checklist : nil, live: task?.busy == true && card == nil && inWindow == nil,
                                              whereLine: card?.kind == "merge" || card?.kind == "release" ? nil : task.flatMap { Where.line($0) }, openDiff: seeDiff)
                                    if card != nil || inWindow != nil {
                                        VStack(spacing: 0) {
                                            // Read from its beginning, its top edge is under the line on top, not cut by it.
                                            Color.clear.frame(height: 14).id(Self.decide)
                                            if let card {
                                                TaskCard(store: store, card: card, task: task, parts: $parts, openDiff: seeDiff)
                                            } else if let inWindow {
                                                TimelineView(Seen.every30(Seen.shared.main)) { tl in InWindowCard(task: inWindow, now: tl.date, store: store, inTask: true) }
                                            }
                                        }
                                        .padding(.top, -14)
                                    }
                                    Color.clear.frame(height: bottom == nil ? 12 : max(barH, 60)).id(Self.end)
                                }
                                .padding(.horizontal, 22).padding(.top, 14)
                                .background(GeometryReader { g in Color.clear.preference(key: ScrollEnd.self, value: EndGeo(maxY: g.frame(in: .named("detail")).maxY, height: g.size.height)) })
                            }
                            .coordinateSpace(name: "detail")
                            .background(GeometryReader { g in
                                Color.clear.onAppear { viewH = g.size.height }.onChange(of: g.size.height) { _, h in
                                    viewH = h
                                    // The window got lower, the message box higher: still at the end.
                                    if atBottom, landedFor != nil { DispatchQueue.main.async { proxy.scrollTo(Self.end, anchor: .bottom) } }
                                }
                            })
                            .onPreferenceChange(ScrollEnd.self) { geo in MainActor.assumeIsolated {
                                atBottom = geo.maxY - viewH < 80
                                if atBottom { newBelow = false }
                                let step = Self.pinStep(pinned: pinned, was: endGeo, now: geo, viewH: viewH)
                                endGeo = geo
                                pinned = step.pinned
                                if step.stick, landedFor != nil { stick(proxy) }
                            } }
                            .onAppear { land(proxy, ready: detail != nil) }
                            .onChange(of: activity) { _, _ in
                                Outbox.shared.settle(taskId, detail: detail, busy: task?.busy ?? false, ui: s)
                                if landedFor == nil { land(proxy, ready: detail != nil) }
                                else if atBottom { follow(proxy) }
                                else { newBelow = true }
                            }
                            .onChange(of: outcomes) { _, _ in Outbox.shared.settle(taskId, detail: detail, busy: task?.busy ?? false, ui: s) }
                            .onChange(of: task?.busy) { _, b in Outbox.shared.settle(taskId, detail: detail, busy: b ?? false, ui: s) }
                            .onChange(of: task?.checklist?.items.count) { _, _ in if atBottom, landedFor != nil { DispatchQueue.main.async { proxy.scrollTo(Self.end, anchor: .bottom) } } }
                            // Something to decide while it is looked at: in sight.
                            .onChange(of: card?.id) { _, id in if id != nil, atBottom { landedFor = nil; land(proxy, ready: detail != nil) } else if id != nil { newBelow = true } }
                            .overlay(alignment: .top) {
                                // What scrolls under the top line fades out instead of being cut through.
                                LinearGradient(colors: [.csCard, Color.csCard.opacity(0)], startPoint: .top, endPoint: .bottom).frame(height: 14).allowsHitTesting(false)
                            }
                            .overlay(alignment: .bottomTrailing) {
                                if newBelow {
                                    Button {
                                        withAnimation(.easeOut(duration: 0.2)) { proxy.scrollTo(Self.end, anchor: .bottom) }
                                        newBelow = false
                                        pinned = true
                                    } label: { Label(L("detail.newBelow"), systemImage: "arrow.down") }
                                        .buttonStyle(PillStyle(kind: .soft, height: 30, font: 13, hPad: 13)).fixedSize()
                                        .padding(.trailing, 20).padding(.bottom, (bottom == nil ? 0 : barH) + 10)
                                }
                            }
                        }
                        if let bottom {
                            VStack(spacing: 0) {
                                LinearGradient(colors: [Color.csCard.opacity(0), Color.csCard], startPoint: .top, endPoint: .bottom).frame(height: 18).allowsHitTesting(false)
                                if barOn, let task {
                                    NowLines(detail: detail, task: task, openBackground: openBackground, early: early, fixed: true)
                                        .padding(.horizontal, 22).padding(.bottom, 6).frame(maxWidth: .infinity, alignment: .leading).background(Color.csCard)
                                }
                                bottom.environment(\.slash, slash).padding(.horizontal, 14).padding(.bottom, 14).background(Color.csCard)
                            }
                            .background(GeometryReader { g in Color.clear.onAppear { barH = g.size.height }.onChange(of: g.size.height) { _, h in barH = h } })
                        }
                    }
                }
            }
        }
        .task(id: taskId + "|\(MainRefresh.shared.tick)") { store.act(["type": "requestDetail", "task_id": taskId, "page": page]) }
        // The people of this window (task-people.md): read again when someone here, or a conversation, moved.
        .task(id: task.map { TaskPeopleRows.key(store, task: $0) }) {
            if let task, bottom != nil, TaskPeopleItems.shown(store) { await TaskPeopleBook.shared.load(store, task: task, key: TaskPeopleRows.key(store, task: task)) }
        }
        .modifier(KeptParts(card: card?.id, parts: $parts))
        // Conversation page open, main window visible and in use: a new result counts as seen (on opening, a result arriving while open, the person returning to this window)
        .modifier(SeenWhenShown(store: store, task: taskId, showing: Seen.shared.main))
    }

    private static let end = "detail.end"
    private static let decide = "detail.decide"

    /// At the end and something came: down to it smoothly, once for what came together, never while reading above.
    private func follow(_ proxy: ScrollViewProxy) {
        guard !following else { return }
        following = true
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.12) {
            following = false
            guard atBottom else { return }
            withAnimation(.easeOut(duration: 0.25)) { proxy.scrollTo(Self.end, anchor: .bottom) }
        }
    }

    /// Nothing to show yet: no changes, no commands, no conversation.
    static func blank(_ d: Detail?, _ diff: TaskDiff?) -> Bool {
        (diff?.files.isEmpty ?? true) && (d?.commands.isEmpty ?? true) && (d?.running.isEmpty ?? true) && (d?.messages.isEmpty ?? true)
            && (d?.steps.isEmpty ?? true)
    }

    /// Once, when its detail is in: always to the last message, a plan and a long change too
    /// (they used to open at their beginning, so it was sometimes the end, sometimes
    /// the start). Again a moment later, for what was measured after the first pass.
    private func land(_ proxy: ScrollViewProxy, ready: Bool) {
        guard ready, landedFor == nil else { return }
        landedFor = taskId
        guard !Arg.has("-CouchShipScrollTop") else { pinned = false; return }   // screenshots: read from the top
        if (card?.parts.count ?? 0) > 1 {
            // Several questions at once: at the card's top edge, the first question, not the last
            // Short enough to fit, scrolling its top up stops at the end anyway, and the
            // end held again from there; taller, it is let go of, so nothing pulls it down to the button.
            pinned = false
            DispatchQueue.main.async { proxy.scrollTo(Self.decide, anchor: .top) }
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.25) { if landedFor == taskId { proxy.scrollTo(Self.decide, anchor: .top) } }
            return
        }
        pinned = true
        DispatchQueue.main.async { proxy.scrollTo(Self.end, anchor: .bottom) }
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.25) { if landedFor == taskId { proxy.scrollTo(Self.end, anchor: .bottom) } }
    }
}

/// The conversation's bottom edge in the scroll view and its whole height.
struct EndGeo: Equatable {
    var maxY: CGFloat = 0
    var height: CGFloat = 0
}

private struct ScrollEnd: PreferenceKey {
    static let defaultValue = EndGeo()
    static func reduce(value: inout EndGeo, nextValue: () -> EndGeo) { value = nextValue() }
}

extension TaskDetailView {
    /// Held at the end or not, and whether to put it back there. Scrolled up, off the end: the
    /// person did it, let go — asked first, whatever the height did, since a long change's lines drawn as they come into view
    /// change the height while the person scrolls up, and that used to pull it back down. Otherwise its
    /// height changed while held: back to the end (it used to land once, plus once a quarter second later, so what was
    /// measured after that — pictures, a long change — left it short of the end). Back at the very end by hand: held again.
    static func pinStep(pinned: Bool, was: EndGeo, now: EndGeo, viewH: CGFloat) -> (pinned: Bool, stick: Bool) {
        let grew = abs(now.height - was.height) > 1
        if pinned {
            // How far down it is scrolled is height − bottom edge (plus a constant): smaller means it went up. Growth
            // anywhere moves both by the same amount, so only the person's scrolling changes it. Not on the first measure.
            let movedUp = was.height > 0 && (now.height - now.maxY) < (was.height - was.maxY) - 4
            if movedUp, now.maxY - viewH > 2 { return (false, false) }
            if grew { return (true, true) }
            return (true, false)
        }
        return (now.maxY - viewH < 2 && !grew, false)
    }

    /// To the last message once for what changed together, if still held.
    fileprivate func stick(_ proxy: ScrollViewProxy) {
        guard !sticking, !Arg.has("-CouchShipScrollTop") else { return }
        sticking = true
        DispatchQueue.main.async {
            sticking = false
            if pinned { proxy.scrollTo(Self.end, anchor: .bottom) }
        }
    }
}

/// The line on top of a task, always there: back, its name on one line, under it the project and what it used and cost
/// (a click: this task's usage), "Go to Terminal" where its window is in a terminal of the person's own, and "···".
struct DetailBar: View {
    let store: StateStore
    let task: TaskItem?
    let name: String
    let project: String
    let startedAt: Date?
    let files: Int
    let openUsage: () -> Void
    let openDiff: (() -> Void)?
    let slash: () -> Void
    @Environment(\.detailBack) private var back
    @Environment(\.openTask) private var openTask
    @State private var overUsed = false

    var body: some View {
        HStack(spacing: 10) {
            if let back {
                Button(action: back.go) { RoundIcon(symbol: "chevron.left") }
                    .buttonStyle(.plain).keyboardShortcut("[", modifiers: .command).accessibilityLabel(L("mini.back")).help(L("mini.back"))
            }
            VStack(alignment: .leading, spacing: 1) {
                Text(name).font(.system(size: 15, weight: .semibold)).lineLimit(1).truncationMode(.tail).help(name)
                HStack(spacing: 10) {
                    // Only when it does not ask about everything.
                    // The default level (official auto) is not shown; only another pick is
                    // Claude Code's own mode, as its picker names it; Auto, the usual one, is not hung.
                    if let t = task, NewTaskForm.mode(of: t) != "auto" {
                        Text(L("mode." + NewTaskForm.mode(of: t))).fontWeight(.semibold).foregroundStyle(Color.csSecondary).fixedSize()
                    }
                    Text(Fmt.project(project)).lineLimit(1).truncationMode(.tail).help(project)
                    if let t = task, let n = t.usageTokens, n > 0 {
                        let tip = t.usageMoney.map { L("composer.usageHelp %@ %@", Fmt.tokens(n), $0) } ?? L("composer.usageHelpOnly %@", Fmt.tokens(n))
                        Button(action: openUsage) {
                            HStack(spacing: 10) {
                                Text(Fmt.tokens(n))
                                if let m = t.usageMoney { Text(verbatim: m) }
                            }
                            .monospacedDigit().foregroundStyle(overUsed ? Color.csText : .csSecondary).fixedSize().contentShape(Rectangle())
                        }
                        .buttonStyle(.plain).onHover { overUsed = $0 }.help(tip).accessibilityHint(tip)
                    }
                }
                .font(.system(size: 12)).foregroundStyle(Color.csSecondary)
                // Split off from another: "↳ Split from "X" ›" always there under the name, a click opens that one
                // (it was only in "···", which keeps it). In the mini
                // window, which opens no other task's detail, the words without the arrow on the right.
                if let t = task, let from = Split.from(t), let p = t.parent {
                    Button { openTask?.go(p) } label: {
                        HStack(spacing: 4) {
                            SplitArrow(size: 10)
                            Split.line(from).font(.system(size: 12)).lineLimit(1).truncationMode(.middle)
                            if openTask != nil { Image(systemName: "chevron.right").font(.system(size: 9, weight: .semibold)).foregroundStyle(Color.csSecondary) }
                        }
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain).disabled(openTask == nil).help(from).accessibilityLabel(L("task.from %@", from))
                    .padding(.top, 2)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.leading, back == nil ? 8 : 0)
            if let t = task, Terminals.shared.away(t.id) {
                Button { Terminals.shared.go(t.id) {} } label: {
                    HStack(spacing: 4) { Text(L("dock.toTheirs")); Image(systemName: "arrow.up.forward").font(.system(size: 10, weight: .bold)) }
                }
                .buttonStyle(PillStyle(kind: .mild, height: 28, font: 12.5, hPad: 11)).fixedSize().accessibilityIdentifier("toTheirs")
            }
            if let task { menu(task) }
        }
        .padding(.horizontal, 12).padding(.top, 10).padding(.bottom, 8)
        .background(Color.csCard)
    }

    /// What used to stand over the conversation: when it was started, how it asks, its changes, what it used; then
    /// compacting its memory and a slash command, sent to the window as the phone does; then Ignore.
    private func menu(_ t: TaskItem) -> some View {
        let stopped = t.window == "stopped"
        return Menu {
            // "People" first: who is here, "Add someone"; only with contacts on this computer.
            if TaskPeopleItems.shown(store) {
                Section(L("p.task.people.title")) { TaskPeopleItems(store: store, task: t) }
            }
            Section(name) {
                if let s = Fmt.started(startedAt) { Text(s) }
                // Where it was split off from, and what was split off from it.
                if let from = Split.from(t), let p = t.parent {
                    Button(Fmt.flat(L("task.from %@", from))) { openTask?.go(p) }.disabled(openTask == nil)
                }
                tier(t)
                if let openDiff { Button(L("detail.changes") + "  " + L("merge.filesN %lld", files), action: openDiff) }
                if let u = t.usageTokens, u > 0 { Button([L("detail.used"), Fmt.tokens(u), t.usageMoney].compactMap { $0 }.joined(separator: "  "), action: openUsage) }
            }
            let off = Split.off(t.id)
            if !off.isEmpty {
                Section(L("task.splitOff %lld", off.count)) {
                    ForEach(off) { k in Button(k.title) { openTask?.go(k.id) }.disabled(openTask == nil) }
                }
            }
            Section {
                Button(L("more.compact")) { store.act(["type": "say", "task_id": t.id, "text": "/compact"]) }.disabled(stopped)
                Button(L("more.slash"), action: slash).disabled(stopped)
                if stopped { Text(L("more.stopped")) }
            }
            Section { Button(L(t.hidden ? "tasks.unhide" : "more.hide")) { store.act(["type": "hideTask", "task_id": t.id, "hidden": !t.hidden]) } }
        } label: {
            RoundIcon(symbol: "ellipsis")
        }
        .menuStyle(.button).buttonStyle(.plain).menuIndicator(.hidden).fixedSize()
        .accessibilityLabel(L("more.label")).help(L("more.label"))
    }

    /// How it asks: Ask me each time and Routine auto change at once; Official auto only for a new task.
    @ViewBuilder private func tier(_ t: TaskItem) -> some View {
        // Claude Code's own modes, switched at any time as in its picker:
        // the core has the window itself switched, with the desktop app's own tool.
        let now = NewTaskForm.mode(of: t)
        let set = { (m: String) in store.act(["type": "setTier", "task_id": t.id, "tier": m == "auto" ? "official" : "ask", "mode": m]) }
        Menu(L("mode.label") + "  " + L("mode." + now)) {
            ForEach(NewTaskForm.modes, id: \.self) { m in
                // Don't ask is set only as a window starts (Claude Code can't switch into it, nor
                // the desktop app): picked for a new task, not here.
                let fixed = m == "dontAsk" && now != m
                Toggle(isOn: Binding(get: { now == m }, set: { if $0 && now != m { set(m) } })) {
                    Text(L("mode." + m)); Text(L(fixed ? "mode.dontAskStarted" : "mode." + m + "Small"))
                }
                .disabled(fixed)
            }
        }
    }

    /// "Routine auto  1:32 left".
    static func tierName(_ t: TaskItem, now: Date) -> String {
        switch t.tier {
        case "auto":
            guard let a = t.awayUntil, a > now else { return L("tier.auto") }
            let m = Int(a.timeIntervalSince(now) / 60)
            return Fmt.flat(L("tier.autoLeft %@", String(format: "%d:%02d", m / 60, m % 60)))
        case "official": return L("tier.official")
        default: return L("tier.ask")
        }
    }
}

/// Where the changes stand and whether the person has to do something (the phone's `whereLine`).
enum Where {
    static func line(_ t: TaskItem) -> String? { line(stage: t.stage, busy: t.busy, files: files(t, listed: 0), inCopy: t.inCopy) }

    /// "Changed N files" has one source (the phone's `changedFiles`; Home said 1064, the task's page 200):
    /// what the core counted not yet saved (`uncommitted`, the number on its card, the true total past 200). The page's own
    /// count of what it shows (`listed`) only for a task already saved (the saved version's files) or from an older core that
    /// does not count; the core saying 0 is 0 (a task just opened, nothing changed, read
    /// "Changed 200 files" off a list of the folder's old changes).
    static func files(_ t: TaskItem?, listed: Int) -> Int {
        guard let t, let n = t.uncommitted else { return listed }
        if n > 0 { return n }
        return ["committed", "merged", "released", "verified"].contains(t.stage) ? listed : 0
    }

    /// Working right in the project with nothing unsaved: whether it changed anything can't be told, so no sentence.
    static func line(stage: String, busy: Bool, files: Int, inCopy: Bool) -> String? {
        switch stage {
        case "verified": return L("where.verified")
        case "released": return L("where.released")
        case "merged": return L("where.merged")
        case "committed": return L("where.saved")
        default: break
        }
        if files > 0 { return L(busy ? "where.busy %lld" : inCopy ? "where.unfinished %lld" : "where.direct %lld", files) }
        return inCopy || stage == "no_change" ? L("where.none") : nil
    }
}

/// How far it is, one card: the head as
/// Home's "Working on it" card, with the same ring, sizes and spaces (the ring on the left, "On step N" in bold on its right and
/// that step's words under it); then every step in its order on one thin thread down from the ring, never folded and never
/// scrolling in itself: done a green tick and faint words, going the green wheel and bold words, not
/// begun a thin ring. How many files it changed on a line of its own, a click showing them. Read only.
struct StepsCard: View {
    let list: ChecklistInfo?
    let live: Bool
    let whereLine: String?
    let openDiff: (() -> Void)?

    /// Home's card: 16 at the sides, 13 over and under, 13 between the ring and the words (ListRow).
    static let side: CGFloat = 16, gap: CGFloat = 13

    var body: some View {
        if let list {
            VStack(alignment: .leading, spacing: 0) {
                HStack(spacing: Self.gap) {
                    Dial(at: list.at)
                    VStack(alignment: .leading, spacing: 3) {
                        Text(Self.head(list)).font(.system(size: 15, weight: .semibold)).foregroundStyle(Color.csText)
                            .fixedSize(horizontal: false, vertical: true)
                        if let c = list.current {
                            Text(verbatim: c.text).font(.system(size: 13)).foregroundStyle(Color.csBody).lineLimit(2).fixedSize(horizontal: false, vertical: true)
                        }
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                }
                .padding(.horizontal, Self.side).padding(.top, 13).padding(.bottom, 12)
                .accessibilityElement(children: .combine)
                VStack(alignment: .leading, spacing: 0) {
                    ForEach(Array(list.items.enumerated()), id: \.offset) { i, s in
                        row(s, last: i == list.items.count - 1)
                    }
                }
                .padding(.horizontal, Self.side).padding(.bottom, 14)
                if let whereLine {
                    Rectangle().fill(Color.csDotGray.opacity(0.35)).frame(height: 1).padding(.leading, Self.side)
                    changes(whereLine)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .environment(\.onInset, true)
            .background(RoundedRectangle(cornerRadius: 18, style: .continuous).fill(Color.csInset))
            .clipShape(RoundedRectangle(cornerRadius: 18, style: .continuous))
        } else if let whereLine {
            if openDiff != nil {
                changes(whereLine).background(RoundedRectangle(cornerRadius: 18, style: .continuous).fill(Color.csInset))
            } else {
                // Nothing to open: a sentence, not a card.
                Text(whereLine).font(.system(size: 13)).foregroundStyle(Color.csSecondary).fixedSize(horizontal: false, vertical: true)
            }
        }
    }

    /// "On step 3"; between two steps how many are done; "All done".
    static func head(_ list: ChecklistInfo) -> String {
        if let c = list.current { return L("steps.atN %lld", c.n) }
        if list.done == list.items.count { return L("detail.allDone") }
        return L("step.done %lld %lld", list.done, list.items.count)
    }

    /// One step: its mark in a column as wide as the ring, on the thread to the next one; its words where the head's are.
    private func row(_ s: ChecklistInfo.Step, last: Bool) -> some View {
        HStack(alignment: .top, spacing: Self.gap) {
            StepMark(status: s.status, live: live).frame(width: Dial.size, height: 18)
            Text(verbatim: s.text).font(.system(size: 14, weight: s.status == "in_progress" ? .semibold : .regular))
                .foregroundStyle(s.status == "completed" ? Color.csSecondary : Color.csText)
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.top, 0.5).padding(.bottom, last ? 0 : 12)
        }
        .background(alignment: .topLeading) {
            if !last {
                Rectangle().fill(Color.csDotGray.opacity(0.45)).frame(width: 1.5)
                    .padding(.top, 20).padding(.bottom, -1).padding(.leading, Dial.size / 2 - 0.75)
            }
        }
        .accessibilityElement(children: .combine)
    }

    @ViewBuilder private func changes(_ t: String) -> some View {
        let words = Text(t).font(.system(size: 13)).foregroundStyle(Color.csBody).multilineTextAlignment(.leading).fixedSize(horizontal: false, vertical: true)
        if let openDiff {
            Button(action: openDiff) {
                HStack(spacing: 12) {
                    words.frame(maxWidth: .infinity, alignment: .leading)
                    Text(L("detail.seeChanges")).font(.system(size: 13, weight: .semibold)).foregroundStyle(Color.csOrangeText).fixedSize()
                }
                .padding(.horizontal, 16).padding(.vertical, 9).frame(minHeight: 42).contentShape(Rectangle()).hoverable(radius: 0)
            }
            .buttonStyle(.plain)
        } else {
            words.padding(.horizontal, 16).padding(.vertical, 12)
        }
    }
}

/// One step's mark: a thin ring not begun, a green tick done, the small green wheel for the one going (still while
/// nothing runs: it is not known to move).
struct StepMark: View {
    let status: String
    var live = true
    var body: some View {
        Group {
            switch status {
            case "in_progress" where live: RunWheel(size: 13)
            case "completed": Image(systemName: "checkmark.circle.fill").foregroundStyle(Color.csGreen)
            default: Image(systemName: "circle").foregroundStyle(status == "in_progress" ? Color.csRunText : Color.csDotGray)
            }
        }
        .font(.system(size: 15, weight: .light))
        .accessibilityHidden(true)
    }
}

/// What is to be decided, as the last card of the conversation: which kind it
/// is, the thing itself, all there is to read about it, and the buttons.
struct TaskCard: View {
    let store: StateStore
    let card: Card
    let task: TaskItem?
    @Binding var parts: PartsAnswer
    var openDiff: (() -> Void)? = nil

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            KindLine(text: CardText.type(card))
            AskBody(card: card, task: task, parts: $parts, openDiff: openDiff, submit: { if let c = card.choice(parts) { answer(c) } })
            AnswerButtons(card: card, task: task, place: .task, parts: $parts, answer: { answer($0, $1) })
            if card.kind == "merge" { MergeDetails(card: card) }
        }
        .environment(\.onInset, true)
        .padding(.horizontal, 18).padding(.top, 14).padding(.bottom, 18)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(RoundedRectangle(cornerRadius: 18, style: .continuous).fill(Color.csInset))
        .opacity(card.sending == .expired ? 0.55 : 1)
    }

    private func answer(_ choice: String, _ reason: String? = nil) {
        guard card.sending != .sending, card.sending != .slow else { return }
        var a: [String: Any] = ["type": "answerCard", "card_id": card.id, "choice": choice]
        if let reason { a["reason"] = reason }
        store.act(a)
    }
}

/// All there is to read before answering: in the conversation's last card, and on the mini window's page of one card.
struct AskBody: View {
    let card: Card
    let task: TaskItem?
    @Binding var parts: PartsAnswer
    var openDiff: (() -> Void)? = nil
    var submit: () -> Void = {}
    @Environment(\.miniType) private var mini
    @Environment(\.onInset) private var onInset

    var body: some View {
        // Several questions have their own titles.
        if card.parts.count < 2 {
            let (title, rest) = card.kind == "question" ? CardText.split(CardText.title(card, task: task)) : (CardText.title(card, task: task), nil)
            Text(title).font(.system(size: mini ? 15 : 17, weight: .bold)).lineSpacing(2).fixedSize(horizontal: false, vertical: true).textSelection(.enabled)
            if let rest { Text(rest).font(.system(size: mini ? 13 : 14)).lineSpacing(2).foregroundStyle(Color.csBody).fixedSize(horizontal: false, vertical: true).textSelection(.enabled) }
        }
        switch card.kind {
        case "question" where !card.ticked.isEmpty: PartsBody(questions: card.ticked, parts: $parts, submit: submit)
        case "question" where card.freeText == true:
            // Something an older window asked in a way only it can take.
            Text(L("q.backToWindowSmall")).font(.system(size: 13)).foregroundStyle(Color.csSecondary).fixedSize(horizontal: false, vertical: true)
        case "question" where card.atComputer != nil:
            // "Do at your computer": why it cannot be done on the phone, small, under what to do.
            if let why = card.atComputer?.why?.nonEmpty { WhyLine(text: why) }
        case "plan": if let t = card.text, !t.isEmpty { Markdown(text: t, size: mini ? 13.5 : 15) }
        case "merge": MergeBody(card: card, openDiff: openDiff)
        case "release": release
        case "permission": permission
        default: EmptyView()
        }
    }

    @ViewBuilder private var permission: some View {
        switch card.permKind {
        case "run":
            let read = card.explain.flatMap { $0.impact == "unknown" ? nil : $0 }
            if let read { ExplainLines(explain: read) }
            Effect(impact: read == nil ? "unknown" : nil, command: card.command, lines: 5)
        case "edit":
            // The file's folder, one line of how much changes, then each line with long lines wrapping.
            VStack(alignment: .leading, spacing: 2) {
                if let f = card.file, let dir = FileName.split(f).0 { Text(dir).lineLimit(1).truncationMode(.middle) }
                if let l = Fmt.lines(add: card.add ?? card.diff?.filter { $0.op == "+" }.count, del: card.del ?? card.diff?.filter { $0.op == "-" }.count) { Text(l) }
            }
            .font(.system(size: 13)).foregroundStyle(Color.csSecondary)
            if let d = card.diff, !d.isEmpty { DiffLines(lines: d, fill: onInset ? .csCard : .csInset) }
        case "web": if let u = card.url { Effect(impact: nil, command: u, lines: 3) }
        default: if let p = card.params { Effect(impact: nil, command: p, lines: 5) }
        }
    }

    /// A version to publish: what it takes along, and what pressing the button starts.
    @ViewBuilder private var release: some View {
        if let v = card.liveVersion {
            Text(Fmt.flat(L("release.live %@ %@", card.lastReleaseAt.map(Fmt.day) ?? "—", v))).font(.system(size: 13)).foregroundStyle(Color.csSecondary).fixedSize(horizontal: false, vertical: true)
        }
        VStack(alignment: .leading, spacing: 6) {
            Text(L("release.takesN %lld", card.items?.count ?? 0)).font(.system(size: 13, weight: .semibold)).foregroundStyle(Color.csBody)
            VStack(alignment: .leading, spacing: 0) {
                ForEach(card.items ?? []) { i in
                    ViewThatFits(in: .horizontal) {
                        HStack(spacing: 10) { Text(i.name).fixedSize(); Spacer(minLength: 8); merged(i) }
                        VStack(alignment: .leading, spacing: 2) { Text(i.name).fixedSize(horizontal: false, vertical: true); merged(i) }.frame(maxWidth: .infinity, alignment: .leading)
                    }
                    .font(.system(size: 14, weight: .semibold))
                    .padding(.horizontal, 13).padding(.vertical, 9)
                    if i.id != card.items?.last?.id { Rectangle().fill(Color.csLine).frame(height: 1).padding(.leading, 13) }
                }
            }
            .background(RoundedRectangle(cornerRadius: 12, style: .continuous).fill(onInset ? Color.csCard : .csInset))
        }
        VStack(alignment: .leading, spacing: 5) {
            Text(L("release.how")).fontWeight(.semibold).foregroundStyle(Color.csBody)
            ForEach(["release.how1", "release.how2", "release.how3"], id: \.self) { Text(L($0)).fixedSize(horizontal: false, vertical: true) }
        }
        .font(.system(size: 13)).foregroundStyle(Color.csSecondary)
    }

    private func merged(_ i: ReleaseItem) -> some View {
        Text(Fmt.with("tasks.atMerged %@", i.mergedAt) ?? "—").font(.system(size: 12)).foregroundStyle(Color.csSecondary).fixedSize()
    }
}

/// What is running now. The computer logs a command when it starts, so a running one is in `commands` too: matched by
/// command and start time.
enum CommandsBlock {
    struct Row: Equatable {
        var command: String
        var at: Date?
        var running: Bool
        /// The command in plain words, when the computer could read it.
        var explain: CmdExplain? = nil
    }

    /// What is running now: the detail's list, else the task's one running command. The plain
    /// words come from the logged command of the same start, else from the task's running one.
    static func running(_ d: Detail?, task: TaskItem?) -> [Row] {
        if let d, !d.running.isEmpty {
            return d.running.map { r in
                let said = d.commands.last { $0.command == r.command && $0.at == r.since }?.explain
                    ?? (task?.running == r.command ? task?.runningExplain : nil)
                return Row(command: r.command, at: r.since, running: true, explain: said)
            }
        }
        if let c = task?.running { return [Row(command: c, at: task?.runningSince, running: true, explain: task?.runningExplain)] }
        return []
    }
}

/// Where the core keeps pasted pictures: `images` beside `run/ui.sock` in its data folder.
enum Pictures {
    static var dir: URL {
        URL(fileURLWithPath: CoreClient.defaultSocket()).deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("images")
    }
    /// The original, whatever its type.
    static func original(_ id: String) -> URL? {
        let names = (try? FileManager.default.contentsOfDirectory(atPath: dir.path)) ?? []
        return names.first { $0.hasPrefix(id + ".orig.") }.map { dir.appendingPathComponent($0) }
    }
    /// The preview, or the original when there is none.
    static func load(_ id: String) -> NSImage? {
        NSImage(contentsOf: dir.appendingPathComponent(id + ".jpg")) ?? original(id).flatMap { NSImage(contentsOf: $0) }
    }
}

/// One pasted picture in the conversation: a thumbnail that opens the original in Preview. The
/// plugin sends the picture just after the words, so it is looked for again for a few seconds.
struct PictureThumb: View {
    let image: MsgImage
    @State private var loaded: NSImage?
    @State private var gaveUp = false

    /// At most 220 × 160 in its own shape, never larger than it is: the line round it follows the picture.
    static func size(_ i: NSImage) -> CGSize {
        guard i.size.width > 0, i.size.height > 0 else { return CGSize(width: 220, height: 160) }
        let k = min(220 / i.size.width, 160 / i.size.height, 1)
        return CGSize(width: i.size.width * k, height: i.size.height * k)
    }

    var body: some View {
        Group {
            if let loaded {
                let z = Self.size(loaded)
                Image(nsImage: loaded).resizable().frame(width: z.width, height: z.height)
                    .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
                    .overlay(RoundedRectangle(cornerRadius: 10, style: .continuous).stroke(Color.csLine, lineWidth: 0.5))
                    .onTapGesture { if let u = Pictures.original(image.id) { NSWorkspace.shared.open(u) } }
                    .help(L("detail.pictureOpen"))
                    .accessibilityLabel(image.name ?? L("detail.picture"))
            } else {
                VStack(spacing: 4) {
                    Image(systemName: "photo").font(.system(size: 18)).foregroundStyle(Color.csSecondary)
                    // While it comes, the picture's place only: no file name.
                    if gaveUp {
                        Text(L("detail.pictureMissing")).font(.system(size: 12)).foregroundStyle(Color.csSecondary)
                            .multilineTextAlignment(.center).lineLimit(2)
                    }
                }
                .padding(10).frame(width: 150, height: 96)
                .background(RoundedRectangle(cornerRadius: 10, style: .continuous).fill(Color.csInset))
            }
        }
        .task(id: image.id) {
            for _ in 0..<20 {
                if let i = Pictures.load(image.id) { loaded = i; return }
                try? await Task.sleep(nanoseconds: 500_000_000)
            }
            gaveUp = true
        }
    }
}

/// "+86 lines  -4 lines": added green, removed red, a part that is 0 left out.
struct LineCounts: View {
    let add: Int
    let del: Int
    var body: some View {
        HStack(spacing: 8) {
            if add > 0 { Text(L("lines.add %lld", add)).foregroundStyle(Color.csOkFg) }
            if del > 0 { Text(L("lines.del %lld", del)).foregroundStyle(Color.csRedText) }
        }
        .font(.system(size: 12)).lineLimit(1).fixedSize()
    }
}

/// The green "New" tag after a new file's name.
struct NewFileTag: View {
    var body: some View {
        Text(L("detail.newFile")).font(.system(size: 12, weight: .semibold))
            .padding(.horizontal, 6).padding(.vertical, 2)
            .background(Capsule().fill(Color.csOkBg)).foregroundStyle(Color.csOkFg)
            .fixedSize()
    }
}

/// A change line by line: the "+""-" in a column of its own, so a long line
/// wraps under its own text and not under the mark; removed red, added green. (No line numbers:
/// the computer does not send where in the file a change is.)
struct DiffLines: View {
    let lines: [DiffLine]
    var fill: Color = .csInset
    var body: some View {
        // Each line drawn as it scrolls into view (a file may have 2 000).
        LazyVStack(alignment: .leading, spacing: 0) {
            ForEach(Array(lines.enumerated()), id: \.offset) { _, l in
                HStack(alignment: .firstTextBaseline, spacing: 6) {
                    Text(verbatim: l.op == " " ? " " : l.op)
                        .foregroundStyle(l.op == "+" ? Color.csOkFg : l.op == "-" ? Color.csRedText : Color.csFaint)
                        .frame(width: 10, alignment: .center)
                    Text(verbatim: l.text)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .fixedSize(horizontal: false, vertical: true)
                }
                .font(.system(size: 12, design: .monospaced))
                .padding(.horizontal, 10).padding(.vertical, 1)
                .background(l.op == "+" ? Color.csAddBg : l.op == "-" ? Color.csDelBg : Color.clear)
            }
        }
        .padding(.vertical, 6)
        .background(RoundedRectangle(cornerRadius: 12, style: .continuous).fill(fill))
        .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
        .textSelection(.enabled)
    }
}
