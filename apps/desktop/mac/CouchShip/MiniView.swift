// The menu bar mini window: 320 wide, as tall as
// it needs up to about 640, the two big buttons fixed at the bottom. What it can do it does here: lists open in place, one thing needing its full text
// takes a page of its own (MiniPages.swift); only the usage, a task's whole story, search and
// “Main window” open the main window.

import SwiftUI

/// What the mini window hands to the app: answers, and the few places that
/// open the main window (which closes the mini window).
struct MiniNav {
    var answer: (_ card: Card, _ choice: String, _ reason: String?) -> Void
    var open: (_ page: String, _ task: String?, _ card: String?) -> Void
    /// A contact's card: the main window on that person, at that matter (`ask:{id}`, `give:{draft}`).
    var person: (_ peer: String, _ sub: String?) -> Void = { _, _ in }
    var dismissHint: () -> Void
}

@MainActor
@Observable
final class MiniSelection {
    /// The card the person opened (a row clicked, ↑↓; 「win:」 + a task id for one waiting in its window); nil: the first
    /// that can be, and then that one while it is there (`kept`): what comes in does not take its place.
    var picked: String?
    var kept: String?
    /// The cards shown since it was opened: none leaves the list because others came in above it.
    var seen: Set<String> = []
    /// The suggestion that is open: what waits is closed meanwhile.
    var suggestion: String?
    /// The first-time hint (only once).
    var hint = false
    /// The page shown instead of the list.
    var page: MiniPage?
    /// Opened in place: every waiting card, every task at work past the 5
    /// shown, every suggestion past the 3 shown, a quiet task's button.
    var allCards = false
    var running = false
    var suggestions = false
    /// Suggestions handled here a moment ago: their line with “Undo” for
    /// 5 seconds, then gone; by stable key.
    var acted: [String: Acted] = [:]
    /// “For later” opened past the 3 shown.
    var laterAll = false
    var stuck: String?
    /// Bumped to bring the open card into sight: a notification clicked.
    var jump = 0
    /// Bumped each time it opens: the list is a new one, at its top.
    private(set) var opening = 0
    /// The new task page's form: the words until sent, the settings as last chosen.
    var newTask = NewTaskForm.last()

    /// Opened again: the list as it usually is, from its top (what was written stays). The popover
    /// keeps its view while closed, so where the list was scrolled to has to go too.
    func reset() {
        opening += 1
        jump = 0
        picked = nil
        kept = nil
        seen = []
        suggestion = nil
        page = nil
        allCards = false
        running = false
        suggestions = false
        acted = [:]
        laterAll = false
        stuck = nil
    }

    /// On this card: open in the list, every card shown when it is not among the first three, or on
    /// its own page when it needs its full text.
    func open(_ c: Card, in s: UIState) {
        guard c.answerHere == true else { page = .card(c.id); return }
        page = nil
        pick(c.id)
        if !DecideModel.waiting(s).prefix(3).contains(where: { $0.id == c.id }) { allCards = true }
        jump += 1
    }

    /// This one open, and nothing else.
    func pick(_ id: String) {
        picked = id
        suggestion = nil
    }

    func model(_ s: UIState, now: Date) -> MiniModel {
        MiniModel(s, now: now, picked: picked ?? kept, seen: seen, other: suggestion.map { listed(s).contains($0) } ?? false, allCards: allCards, allRunning: running)
    }

    /// The keys of the suggestions there are, “For later” with them.
    private func listed(_ s: UIState) -> [String] {
        let d = s.mini.daily
        return (MiniSuggestion.all(TodayData(.obj(["batch": d?.batch ?? .null]))).filter { $0.taken == nil }.map(\.stableKey) + LaterItem.list(d?.later ?? .null).map(\.stableKey))
            .filter { acted[$0] == nil }
    }
}

struct MiniView: View {
    let store: StateStore
    let sel: MiniSelection
    let nav: MiniNav
    @State private var contentHeight: CGFloat = 300
    @State private var still = StillList()
    @State private var hold = Hold()
    @State private var held = Held()
    var onHeight: (CGFloat) -> Void = { _ in }

    var body: some View {
        TimelineView(Seen.every30(Seen.shared.mini)) { tl in
            let s = held.state(store.ui, hold)
            let m = sel.model(s, now: tl.date)
            // A page comes in from the right, the list making way to the left; back is the other
            // way round.
            ZStack(alignment: .top) {
                if let page = sel.page, !gone(page, s) {
                    pageView(page, s, m)
                        .frame(width: MiniMetrics.width, height: MiniMetrics.maxBody + MiniMetrics.footer)
                        .transition(Motion.push)
                } else {
                    list(s, m, now: tl.date)
                        .transition(Motion.pushedAside)
                }
            }
            .frame(width: MiniMetrics.width, alignment: .top)
            .clipped()
            .animation(Motion.move, value: sel.page)
            .environment(\.miniType, true)
            .environment(\.hold, hold)
            .background(Color.csPage)
            .focusable()
            .focusEffectDisabled()
            .onKeyPress(.upArrow) { if sel.page == nil { move(m, -1) }; return sel.page == nil ? .handled : .ignored }
            .onKeyPress(.downArrow) { if sel.page == nil { move(m, 1) }; return sel.page == nil ? .handled : .ignored }
            // On a page Esc goes back to the list first; on the list it closes the mini window.
            .onKeyPress(.escape) {
                guard sel.page != nil else { return .ignored }
                sel.page = nil
                return .handled
            }
            .onChange(of: sel.page) { _, p in
                onHeight(p == nil ? min(contentHeight, MiniMetrics.maxBody) + MiniMetrics.footer : MiniMetrics.maxBody + MiniMetrics.footer)
            }
            .onChange(of: hold.on) { _, _ in held.take(s, hold) }
            // Only while it is looked at: opened again, the first is the open one.
            .onChange(of: Kept(opening: sel.opening, open: m.open, shown: m.items.map(\.id)), initial: true) { _, k in
                guard Seen.shared.mini else { return }
                if let o = k.open { sel.kept = o }
                sel.seen.formUnion(k.shown)
            }
            // Answered (elsewhere too): back to the list.
            .onChange(of: sel.page.map { gone($0, s) } ?? false) { _, g in if g { sel.page = nil } }
        }
    }

    private struct Kept: Equatable { let opening: Int; let open: String?; let shown: [String] }

    private func list(_ s: UIState, _ m: MiniModel, now: Date) -> some View {
        VStack(spacing: 0) {
            ScrollViewReader { proxy in
            ScrollView(.vertical) {
                content(s, m, now: now)
                    .padding(.horizontal, 10).padding(.top, 12)
                    // Scrolled to the end, the last card clears the fade over the bottom edge.
                    .padding(.bottom, contentHeight > MiniMetrics.maxBody ? 30 : 12)
                    .background(GeometryReader { g in
                        Color.clear.preference(key: HeightKey.self, value: g.size.height)
                    })
                    .id("mini.top")
            }
            .scrollIndicators(.never)
            .onChange(of: sel.jump) { _, _ in reveal(proxy) }
            .onAppear { if sel.jump > 0 { reveal(proxy) } }
            }
            .id(sel.opening)
            .overlay(alignment: .bottom) {
                if contentHeight > MiniMetrics.maxBody {
                    LinearGradient(colors: [Color.csPage.opacity(0), .csPage], startPoint: .top, endPoint: .bottom)
                        .frame(height: 36).allowsHitTesting(false)
                }
            }
            footer
        }
        .frame(width: MiniMetrics.width, height: min(contentHeight, MiniMetrics.maxBody) + MiniMetrics.footer)
        .onPreferenceChange(HeightKey.self) { h in
            contentHeight = h
            if sel.page == nil { onHeight(min(h, MiniMetrics.maxBody) + MiniMetrics.footer) }
        }
    }

    /// The one a notification was about in sight, once the list is laid out: from its own top, the first with all that is
    /// over it.
    private func reveal(_ proxy: ScrollViewProxy) {
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.15) {
            let m = sel.model(store.ui, now: .now)
            guard let id = m.open else { return }
            withAnimation(Motion.move) { proxy.scrollTo(id == m.items.first?.id ? "mini.top" : id, anchor: .top) }
        }
    }

    /// A card's page whose card was answered (here, on the phone or in the main window) or went.
    private func gone(_ p: MiniPage, _ s: UIState) -> Bool {
        guard case .card(let id) = p else { return false }
        guard let c = s.mini.cards.first(where: { $0.id == id }) else { return true }
        return c.isGone && c.sending != .expired
    }

    @ViewBuilder private func pageView(_ p: MiniPage, _ s: UIState, _ m: MiniModel) -> some View {
        switch p {
        case .card(let id):
            if let c = s.mini.cards.first(where: { $0.id == id }) {
                MiniCardPage(card: c, task: m.tasksById[c.taskId], answer: { nav.answer(c, $0, $1) }, back: { sel.page = nil }).id(c.id)
                    // Its own card page was opened (a click on the line, “Answer”, arriving from a notification): this counts as seen
                    .onAppear { store.markSeen(c.taskId) }
            }
        case .explain(let kind):
            MiniExplainPage(store: store, sel: sel, kind: kind)
        case .newTask:
            MiniNewTaskPage(store: store, sel: sel)
        }
    }

    /// A banner: its explanation as a page here; the few without one (e.g. a newer app needed) are a
    /// page of the main window.
    private func explain(_ kind: String) {
        if ExplainContent.kinds.contains(kind) { sel.page = .explain(kind) } else { nav.open("explain:" + kind, nil, nil) }
    }

    private func move(_ m: MiniModel, _ by: Int) {
        let ids = m.items.filter(\.opens).map(\.id)
        guard !ids.isEmpty else { return }
        let i = m.open.flatMap(ids.firstIndex) ?? 0
        sel.pick(ids[max(0, min(ids.count - 1, i + by))])
    }

    /// What else changing animates: the rows opened in place, what came in under the list.
    private func motionKey(_ s: UIState, _ m: MiniModel) -> String {
        ["\(sel.allCards)\(sel.running)\(sel.suggestions)\(sel.laterAll)", sel.stuck ?? "", sel.suggestion ?? "",
         sel.acted.keys.sorted().joined(separator: ","), "\(s.mini.daily?.later.array.count ?? 0)", m.ask?.id ?? "",
         s.banners.map(\.kind).joined(separator: ",")].joined(separator: "|")
    }

    @ViewBuilder private func content(_ s: UIState, _ m: MiniModel, now: Date) -> some View {
        // 8 between cards everywhere.
        VStack(alignment: .leading, spacing: 8) {
            // The first-time hint and the reopen banner on top, then other trouble.
            if sel.hint { hintBar }
            if let b = Banner.top(s.banners, coreDown: store.link == .down) { BannerRow(banner: b) { explain(b.kind) } }
            // Without the core what is known is said by the banner.
            if store.link != .down && store.link != .updating {
                statusCard(m, relayUp: m.computer.relay?.up ?? true)
                // Waiting on you → Working → today's suggestions, a thing only once; what is done waits in the main window.
                decide(m, now: now)
                running(m)
                suggestions(m)
            }
        }
        .animation(Motion.move, value: motionKey(s, m))
        .stillList(still, looks: m.items.map { $0.look(open: m.open == $0.id) } + m.running.map { "task:" + $0.id })
    }

    private var hintBar: some View {
        HStack(spacing: 10) {
            Image(systemName: "arrow.up").font(.system(size: 14, weight: .bold)).foregroundStyle(Color.csIconFg)
            Text(L("mini.hint")).font(.system(size: 14, weight: .semibold))
            Spacer(minLength: 4)
            Button(L("mini.hintOk")) { nav.dismissHint() }
                .buttonStyle(PillStyle(kind: .white, height: 36, font: 13)).fixedSize()
        }
        .padding(.horizontal, 14).padding(.vertical, 10)
        .background(RoundedRectangle(cornerRadius: MiniMetrics.cardRadius, style: .continuous).fill(Color.csIconBg))
    }

    private func statusCard(_ m: MiniModel, relayUp: Bool) -> some View {
        Button { nav.open("usage", nil, nil) } label: {
            StatusCardBody(noPhone: PairingState(store.ui.setup).noPhone, up: relayUp,
                           todayTokens: m.computer.todayTokens ?? 0, todayUsd: m.computer.todayUsd,
                           quota: m.computer.quotaNow,
                           trouble: StatusTrouble.of(store.ui.banners, coreDown: store.link == .down)) {
                // The “Phone” page in the main window puts the code up by itself.
                nav.open("phone", nil, nil)
            }
            .cardBox()
            .contentShape(Rectangle())
            .hoverable()
        }
        .buttonStyle(.plain)
        .accessibilityHint(L("mini.statusHint"))
    }

    /// What waits for an answer; nothing at all when nothing does.
    @ViewBuilder private func decide(_ m: MiniModel, now: Date) -> some View {
        if !m.items.isEmpty || m.ask != nil {
            // Every waiting card here, in place; only when some are hidden.
            ListHead(title: L("mini.decide"), all: m.moreCards > 0 ? L(sel.allCards ? "mini.collapse" : "home.all") : nil) { sel.allCards.toggle() }
            if let a = m.ask { askRow(a).transition(Motion.appear) }
            // The latest first, those waiting in their windows among them: one open,
            // the others three lines each, a click opening it here in place.
            ForEach(m.items) { i in waitingRow(i, m, now: now).stillRow(i.id).id(i.id).transition(Motion.appear) }
        }
        LaterBlock(items: m.later, tasks: m.tasksById, now: now, store: store, answer: nav.answer, openCard: { sel.page = .card($0.id) })
    }

    @ViewBuilder private func waitingRow(_ i: Waiting, _ m: MiniModel, now: Date) -> some View {
        switch i {
        case .card(let c):
            let task = m.tasksById[c.taskId]
            let put = { store.act(["type": "cardLater", "card_id": c.id, "later": true]) }
            // Answerable here: open in place; needing its full text: its own page.
            let open = { if c.opensHere { sel.pick(c.id) } else { sel.page = .card(c.id) } }
            Group {
                if c.isGone && c.sending != .expired { GoneLine(card: c, task: task) }
                else if c.isHanded { HandedLine(card: c, task: task) }
                else if m.open == c.id || c.answeredHere || c.sending == .expired {
                    // Those that must be read in full to answer: spread out to write what is asked, “Answer” goes to its own page
                    OpenCard(card: c, task: task, answer: { nav.answer(c, $0, $1) }, putOff: put, go: { sel.page = .card(c.id) })
                } else { CardRow(card: c, task: task, action: open) }
            }
            .contextMenu {
                Button(L("btn.open"), action: open)
                if c.canPutOff { Button(L("decide.later"), action: put) }
            }
        case .window(let t):
            InWindowCard(task: t, now: now, store: store, open: m.open == i.id) { sel.pick(i.id) }
                .contextMenu {
                    Button(L("btn.open")) { sel.pick(i.id) }
                    Button(L("decide.later")) { store.act(["type": "windowAct", "task_id": t.id, "action": "later"]) }
                }
        case .person(let p):
            // A contact's: a request answered here; anything else opens the main window on it.
            let go = { nav.person(p.peer, p.askId.map { "ask:" + $0 } ?? p.draftId.map { "give:" + $0 }) }
            let put = p.kind == "contact" ? nil : { withAnimation(Motion.move) { PersonLater.put(p, true) } }
            PersonCardView(store: store, card: p, open: m.open == i.id, toggle: { sel.pick(i.id) }, go: go, putOff: put)
                .contextMenu {
                    Button(L("btn.open"), action: go)
                    if let put { Button(L("decide.later"), action: put) }
                }
        }
    }

    /// “{M} more”“{M} more”: the rest in place, the line turning into “Hide”.
    private func moreRow(open: Bool, _ text: String, _ action: @escaping () -> Void) -> some View {
        QuietLine(text: open ? L("mini.collapse") : text, open: open, act: action)
    }

    /// A new phone asking to use this computer; a click opens the main window, where
    /// “Allow”“Don’t allow” are.
    private func askRow(_ a: AskState) -> some View {
        ListRow(project: nil, title: a.phone.isEmpty ? L("mini.askAny") : L("mini.ask %@", a.phone), line: StateLine(text: L("mini.askLine")), lineLines: 2)
            .clickCard { nav.open("decide", nil, nil) }
    }

    /// “Working on it”: every task at work that waits for nobody its own card, the
    /// quiet ones on top; at most 5, the rest after “{M} more”. None: not there.
    @ViewBuilder private func running(_ m: MiniModel) -> some View {
        if !m.running.isEmpty {
            // Right under the lone “Later” line: close.
            ListHead(title: L("home.running"), tight: m.items.isEmpty && m.ask == nil && !m.later.isEmpty)
            ForEach(m.running) { t in runningCard(t).stillRow("task:" + t.id).transition(Motion.appear) }
            if m.runningMore > 0 {
                moreRow(open: sel.running, L("mini.runMore %lld", m.runningMore)) { sel.running.toggle() }
            }
        }
    }

    /// One at work: no ring here, the room is for the words; its third line begins with a green
    /// 「3/5」. A quiet one opens “Stop it” in place, the others their terminal or the main window.
    private func runningCard(_ t: TaskItem) -> some View {
        let state = TaskState(t), opened = state.quiet && sel.stuck == t.id
        let open = { Terminals.shared.go(t.id) { nav.open("task", t.id, nil) } }
        return VStack(spacing: 0) {
            // A grey dot at the top right that pulses while running (the small spinner at the start of the third line was removed); still when the computer does not answer.
            ListRow(project: t.project, time: Fmt.corner(t.startedAt), dot: store.link == .down && state.dot == .run ? .still : state.dot,
                    pinned: t.pinned, title: t.title, line: state.plain,
                    away: Terminals.shared.away(t.id), from: t)
            if opened { StuckStop(task: t, store: store).transition(Motion.appear) }
        }
        .clickCard { if state.quiet { sel.stuck = opened ? nil : t.id } else { open() } }
        .taskMenu(open: open) { store.act(["type": "hideTask", "task_id": t.id, "hidden": true]) }
    }

    /// “Today’s suggestions”: each its own card, at most 3, the rest after “{M} more”; one is open at a time.
    /// Not there when daily suggestions are off or did not run today. They come with the mini
    /// window's own data (`mini.daily.batch`), not the main window's
    /// page; a spinner in the cards' place until the batch is there.
    @ViewBuilder private func suggestions(_ m: MiniModel) -> some View {
        let d = store.ui.mini.daily
        let batch = d?.batch ?? .null
        let today = TodayData(.obj(["batch": batch]))
        let items = MiniSuggestion.all(today).filter { $0.taken == nil && sel.acted[$0.stableKey] == nil }
        let acted = sel.acted.sorted { $0.value.at < $1.value.at }
        let n = m.suggestions ?? 0
        if n > 0 || !acted.isEmpty {
            // Right under the lone “Later” line when nothing is at work either.
            ListHead(title: L("mini.todayHead"), tight: m.items.isEmpty && m.ask == nil && !m.later.isEmpty && m.running.isEmpty)
            ForEach(acted, id: \.key) { key, a in
                ActedLine(acted: a, undo: { undoAct(key, a) },
                          reason: { r in sendReason(key, a, r) })
                    .transition(Motion.appear)
            }
            if batch.isNull && n > 0 {
                HStack { Spacer(); Spinner(); Spacer() }
                    .frame(maxWidth: .infinity, minHeight: 64)
                    .cardBox()
                    .accessibilityLabel(L("mini.todayLoading"))
            } else {
                let shown = sel.suggestions ? items : Array(items.prefix(MiniModel.suggestionCap))
                ForEach(shown) { x in
                    let done = { act($0, item: x.id, key: x.stableKey, batch: x.batchId, title: x.title) }
                    card(x.stableKey, project: x.projectKey, title: x.title, why: x.why, mine: !x.canStart,
                         go: x.go(store.ui, start: { startSuggestion(x.title, x.projectKey, x.id, x.stableKey, x.batchId) }, open: { nav.open("task", $0, nil) }, done: { done("done") }),
                         act: { done(x.revisit && $0 == "ignore" ? "snooze" : $0) }, rare: x.revisit || !x.canStart ? nil : .done)
                }
                if items.count > MiniModel.suggestionCap {
                    moreRow(open: sel.suggestions, L("mini.sugMore %lld", items.count - MiniModel.suggestionCap)) { sel.suggestions.toggle() }
                }
            }
        }
        laterGroup(LaterItem.list(d?.later ?? .null).filter { sel.acted[$0.stableKey] == nil },
                   batch: batch["batch_id"].string ?? "later")
    }

    /// “For later”: under today's, kept until started, done or ignored; the
    /// same cards without “Later”.
    @ViewBuilder private func laterGroup(_ list: [LaterItem], batch: String) -> some View {
        if !list.isEmpty {
            ListHead(title: L("today.laterHead"))
            let shown = sel.laterAll ? list : Array(list.prefix(MiniModel.suggestionCap))
            ForEach(shown) { x in
                let done = { act($0, item: "", key: x.stableKey, batch: batch, title: x.title) }
                card(x.stableKey, project: x.projectKey, title: x.title, why: x.why, mine: x.cannotHelp, showLater: false,
                     go: x.cannotHelp ? SuggestionGo(done: { done("done") }) : SuggestionGo(start: { startSuggestion(x.title, x.projectKey, "", x.stableKey, batch) }), act: done, rare: x.cannotHelp ? nil : .done)
            }
            if list.count > MiniModel.suggestionCap {
                moreRow(open: sel.laterAll, L("mini.sugMore %lld", list.count - MiniModel.suggestionCap)) { sel.laterAll.toggle() }
            }
        }
    }

    /// One suggestion: three lines and a small button; opened, all of why and its three buttons.
    @ViewBuilder private func card(_ key: String, project: String?, title: String, why: String?, mine: Bool, showLater: Bool = true, go: SuggestionGo, act: @escaping (String) -> Void, rare: RareAct?) -> some View {
        let name = project.flatMap { k in store.ui.mini.projects.first { $0.id == k && $0.exists }?.name }
        Group {
            if sel.suggestion == key {
                SuggestionOpen(project: name, title: title, why: why, mine: mine, showLater: showLater, go: go, act: act, close: { sel.suggestion = nil }) { EmptyView() }
            } else {
                SuggestionRow(project: name, title: title, why: why, mine: mine, go: go, act: act, showLater: showLater, rare: rare) { sel.suggestion = key }
            }
        }
        .transition(Motion.appear)
    }

    private func dailyAct(_ action: String, _ item: String, _ key: String, _ batch: String, reason: String? = nil) {
        var a: [String: Any] = ["type": "dailyAction", "action": action, "item_id": item, "stable_key": key, "batch_id": batch]
        if let reason { a["reason"] = reason }
        store.act(a)
    }

    /// Done about a suggestion here: sent, its line shown 5 seconds with “Undo” (and the reasons
    /// after “Ignore”), then gone.
    private func act(_ action: String, item: String, key: String, batch: String, title: String) {
        dailyAct(action, item, key, batch)
        let a = Acted(action: action, title: title, item: item, batch: batch)
        sel.acted[key] = a
        let s = sel
        DispatchQueue.main.asyncAfter(deadline: .now() + Motion.undo) {
            if s.acted[key]?.at == a.at { withAnimation(Motion.removal) { s.acted[key] = nil } }
        }
    }

    private func undoAct(_ key: String, _ a: Acted) {
        let back = ["ignore": "unignore", "never": "unnever", "later": "unlater", "done": "undone"][a.action]
        if let back { dailyAct(back, a.item, key, a.batch) }
        sel.acted[key] = nil
    }

    /// A reason picked after “Ignore”: sent on its own (`feedback`), and the line goes at once.
    private func sendReason(_ key: String, _ a: Acted, _ r: String) {
        dailyAct("feedback", a.item, key, a.batch, reason: r)
        sel.acted[key] = nil
    }

    /// “Start”: the new task page here, filled in; nothing starts until “Send”
    /// (the same as the main window).
    private func startSuggestion(_ text: String, _ project: String?, _ item: String, _ key: String, _ batch: String) {
        var f = NewTaskForm(draft: NewTaskDraft(text: text, project: project, daily: DailyRef(batch: batch, item: item, key: key)))
        let last = sel.newTask
        f.takeTier(of: last)
        f.worktree = last.worktree
        f.planFirst = last.planFirst
        f.model = last.model
        f.effort = last.effort
        if f.picked(store.ui) == nil { f.project = last.project }
        sel.newTask = f
        sel.page = .newTask
    }

    private var footer: some View {
        HStack(spacing: 8) {
            Button { nav.open("decide", nil, nil) } label: {
                Label(L("mini.openMain"), systemImage: "sidebar.left")
            }
            .buttonStyle(PillStyle(kind: .white, height: 38, font: 13))
            .keyboardShortcut("o", modifiers: .command)
            Button { sel.page = .newTask } label: {
                Label(L("mini.newTask"), systemImage: "plus")
            }
            .buttonStyle(PillStyle(kind: .soft, height: 38, font: 13))
            .keyboardShortcut("n", modifiers: .command)
            .help(L("mini.newTaskHelp"))
            Button("") { nav.open("search", nil, nil) }.keyboardShortcut("f", modifiers: .command).hidden().frame(width: 0)
        }
        .padding(10)
        .frame(height: MiniMetrics.footer)
        .background(Color.csCard.opacity(0.7))
        .overlay(alignment: .top) { Rectangle().fill(Color.black.opacity(0.1)).frame(height: 0.5) }
    }
}

extension MiniSelection {
    /// Screenshots, the layout sweep and previews (scripts/scenarios.py): `-CouchShipMiniPage`
    /// `card` (the first card answered on its own page) / `plan` / `new` / `explain:<kind>`, and
    /// `-CouchShipMiniOpen` with any of `all,running,stuck,suggestions,suggestion` opened in place
    /// (`running` / `suggestions`: past the 5 / 3 shown; `stuck`: the first quiet task's “Stop it”; `suggestion`: the first).
    func applyArgs(_ s: UIState) {
        switch Arg.value("-CouchShipMiniPage") {
        case "card": page = s.mini.cards.first { $0.answerHere != true && $0.kind != "merge" }.map { .card($0.id) }
        case "plan": page = s.mini.cards.first { $0.kind == "plan" }.map { .card($0.id) }
        case "new": page = .newTask
        case let v? where v.hasPrefix("explain:"): page = .explain(String(v.dropFirst(8)))
        default: break
        }
        let open = Set((Arg.value("-CouchShipMiniOpen") ?? "").split(separator: ",").map(String.init))
        allCards = open.contains("all")
        running = open.contains("running")
        suggestions = open.contains("suggestions")
        if open.contains("suggestion") { suggestion = TodayData(.obj(["batch": s.mini.daily?.batch ?? .null])).suggestions.first { $0.taken == nil }?.stableKey }
        if open.contains("stuck") { stuck = s.mini.tasks.first { $0.quietMin() != nil }?.id }
    }
}

/// A quiet task opened in place: “Stop it”, asked once (as on a card that waits in its window). Its window
/// can't be brought up from here: the core opens only windows waiting on you.
struct StuckStop: View {
    let task: TaskItem
    let store: StateStore
    @State private var confirm = false
    /// “Stop it” sent: turning till the core says how it went; 30 s without word
    /// (slow is not lost), the computer not reached, or a failure, says so in red and shakes the button.
    @State private var sent: (id: String, at: Date)?
    @State private var late = false
    @State private var fails = 0

    var body: some View {
        let outcome = sent.flatMap { Said.outcome(of: $0.id, in: store.ui) }
        let failed = late && outcome == nil || outcome == "failed"
        VStack(alignment: .leading, spacing: 6) {
            if sent != nil, outcome == nil, !late {
                SendPill(label: L("inWindow.btnStop"), phase: .sending, kind: .mild, height: 36, font: 13, sendingText: L("mini.stopping"))
            } else if outcome == "stopped" || outcome == "not_running" {
                SendPill(label: L("inWindow.btnStop"), phase: .delivered, kind: .mild, height: 36, font: 13, doneText: L("mini.stopped"))
            } else {
                Button(L("inWindow.btnStop")) { confirm = true }
                    .buttonStyle(PillStyle(kind: .mild, height: 36, font: 13))
                    .shakeOnFail(fails)
            }
            if failed {
                Text(L("composer.stopFailed")).font(.system(size: 12, weight: .semibold)).foregroundStyle(Color.csRedText)
                    .transition(.opacity)
            }
            Text(L("inWindow.stopNote")).font(.system(size: 12)).foregroundStyle(Color.csSecondary)
                .fixedSize(horizontal: false, vertical: true)
        }
        .padding(.horizontal, 14).padding(.bottom, 13)
        .frame(maxWidth: .infinity, alignment: .leading)
        .animation(Motion.move, value: outcome)
        .animation(Motion.move, value: late)
        .onChange(of: failed) { _, f in if f { fails += 1 } }
        .task(id: sent?.at) {
            late = sent?.id.isEmpty == true
            guard sent != nil, !late else { return }
            try? await Task.sleep(for: .seconds(Receipt.lostAfter + 0.1))
            if !Task.isCancelled { late = true }
        }
        .confirmationDialog(L("inWindow.stopTitle %@", task.title), isPresented: $confirm) {
            Button(L("inWindow.stopConfirm"), role: .destructive) { stop() }
            Button(L("inWindow.cancel"), role: .cancel) {}
        } message: {
            Text(L("inWindow.stopNote"))
        }
    }

    private func stop() {
        Task {
            let body = try? JSONSerialization.data(withJSONObject: ["type": "stop", "task_id": task.id])
            let r = try? await store.client.action(json: body ?? Data())
            sent = ((r?["msg_id"] as? String) ?? "", Date())
        }
    }
}

/// Today's suggestions and “Time to revisit” as the mini window lists them, one after the other.
struct MiniSuggestion: Identifiable {
    let id: String
    let title: String
    let why: String?
    let canStart: Bool
    let projectKey: String?
    let stableKey: String
    let batchId: String
    /// What was already done about it (the core's `taken`): not shown as a card.
    var taken: String? = nil
    /// A “Time to revisit” item: its “Ignore” is “Remind me tomorrow” (`snooze`).
    var revisit = false
    /// Today's suggestion itself (none for “Time to revisit”).
    var whole: Suggestion? = nil

    func go(_ s: UIState, start: @escaping () -> Void, open: @escaping (String) -> Void, done: @escaping () -> Void) -> SuggestionGo {
        whole.map { SuggestionGo($0, in: s, start: start, open: open, done: done) } ?? SuggestionGo(start: start)
    }

    static func all(_ t: TodayData) -> [MiniSuggestion] {
        t.suggestions.map { MiniSuggestion(id: $0.id, title: $0.title, why: $0.why, canStart: $0.actionKind != "cannot_help",
                                           projectKey: $0.projectKey, stableKey: $0.stableKey, batchId: $0.batchId, taken: $0.taken, whole: $0) }
            + t.revisit.map { MiniSuggestion(id: $0.id, title: $0.title, why: $0.note, canStart: true,
                                             projectKey: $0.projectKey, stableKey: $0.stableKey, batchId: $0.batchId,
                                             taken: $0.taken, revisit: true) }
    }
}

enum MiniMetrics {
    static let width: CGFloat = 320   // was 360
    static let footer: CGFloat = 58
    /// About 640 in all; screenshots of what opens further down can draw it
    /// all with `-CouchShipTall`.
    static var maxBody: CGFloat { Arg.has("-CouchShipTall") ? 1400 : 640 - footer }
    /// The cards' corners in the mini window (smaller corner radius; the main window keeps 20).
    static let cardRadius: CGFloat = 12
    /// The command and change boxes inside a card there (the main window keeps 12).
    static let insetRadius: CGFloat = 6
    /// The buttons there (capsules in the main window).
    static let buttonRadius: CGFloat = Corner.button
    /// A card's corner: the mini window's smaller one where the card has the usual 20.
    static func radius(_ r: CGFloat, mini: Bool) -> CGFloat { mini && r == 20 ? cardRadius : r }
}

private struct HeightKey: PreferenceKey {
    static let defaultValue: CGFloat = 0
    static func reduce(value: inout CGFloat, nextValue: () -> CGFloat) { value = max(value, nextValue()) }
}

/// The two limits as bars, 5 hours over 7 days (before that two rings
/// side by side): the name, the bar filled by how much is used, “62% used” on the right, and
/// under the bar when it resets. 80% used and more: yellow bar and “Running low” before the reset
/// time; used up: red bar, “Used up” on the right and “Back at 15:00” under it.
struct QuotaRow: View {
    let quota: Quotas?
    var body: some View {
        if quota?.h5 == nil && quota?.d7 == nil {
            VStack(alignment: .leading, spacing: 2) {
                Text(L("quota.none")).font(.system(size: 13, weight: .semibold))
                Text(L("quota.noneHint")).font(.system(size: 12)).foregroundStyle(Color.csSecondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
            .combinedA11y()
        } else {
            let items = [(L("quota.h5"), quota?.h5), (L("quota.d7"), quota?.d7)]
            VStack(alignment: .leading, spacing: 8) {
                ForEach(items.indices, id: \.self) { i in
                    row(i, items)
                }
            }
        }
    }

    /// The right-hand words of one limit: “62% used”, red “Used up”, or “—” without data.
    private func right(_ q: Quota?) -> Text {
        if let q, Ring.level(pct: q.pct) == .out { return Text(L("quota.out")).foregroundColor(.csRedText) }
        return Text(q.map { L("quota.used %lld", Ring.used($0.pct)) } ?? "—")
    }

    /// Both names (or both right-hand words) stacked, only `shown` visible: the column is as wide as
    /// the wider of the two, so the bars start and end in line in every language.
    private func column(_ texts: [Text], shown: Int, align: Alignment) -> some View {
        ZStack(alignment: align) {
            ForEach(texts.indices, id: \.self) { j in
                texts[j].font(.system(size: 13, weight: .semibold)).fixedSize()
                    .opacity(j == shown ? 1 : 0).accessibilityHidden(j != shown)
            }
        }
    }

    private func row(_ i: Int, _ items: [(String, Quota?)]) -> some View {
        let q = items[i].1
        let names = items.map { Text($0.0) }
        let rights = items.map { right($0.1) }
        let out = q.map { Ring.level(pct: $0.pct) == .out } ?? false
        return VStack(alignment: .leading, spacing: 3) {
            HStack(spacing: 10) {
                column(names, shown: i, align: .leading)
                QuotaBar(pct: q?.pct)
                column(rights, shown: i, align: .trailing)
            }
            if let q {
                HStack(spacing: 10) {
                    column(names, shown: i, align: .leading).hidden().accessibilityHidden(true)
                    Group {
                        if out {
                            Text(q.resetAt.map { L("quota.backAt %@", Fmt.time.string(from: $0)) } ?? "")
                        } else {
                            Text(Fmt.reset(q.resetAt) ?? "")
                        }
                    }
                    .font(.system(size: 12)).foregroundStyle(Color.csSecondary)
                    .fixedSize(horizontal: false, vertical: true)
                    Spacer(minLength: 0)
                }
            }
        }
    }
}

/// One limit's bar: a track, filled by how much is used, green, yellow from 75%, red from 90% (Ring.color).
struct QuotaBar: View {
    /// Percent left, as the core sends it; nil when there is no data (an empty track).
    let pct: Int?
    var least: CGFloat = 40
    var body: some View {
        GeometryReader { g in
            ZStack(alignment: .leading) {
                Capsule().fill(Color.csRingTrack)
                if let pct, Ring.used(pct) > 0 {
                    Capsule().fill(Ring.color(pct: pct))
                        .frame(width: max(6, g.size.width * CGFloat(Ring.used(pct)) / 100))
                }
            }
            // Sliding to the new share.
            .animation(Motion.move, value: pct)
        }
        .frame(minWidth: least, idealWidth: least, maxWidth: .infinity, minHeight: 6, maxHeight: 6)
        .accessibilityHidden(true)
    }
}

/// The one trouble banner: worst first, three tints.
struct BannerRow: View {
    let banner: Banner
    let action: () -> Void
    var body: some View {
        Button(action: action) {
            HStack(spacing: 10) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(title).font(.system(size: 14, weight: .bold))
                    if let s = small { Text(s).font(.system(size: 12)).foregroundStyle(Color.csSecondary).fixedSize(horizontal: false, vertical: true) }
                }
                Spacer(minLength: 4)
                // the banner says what happened; this says what the click shows.
                Text(L("banner.howTo")).font(.system(size: 12, weight: .semibold)).foregroundStyle(Color.csOrangeText)
                    .lineLimit(1).fixedSize()
            }
            .padding(.horizontal, 14).padding(.vertical, 10)
            .frame(minHeight: 52)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(RoundedRectangle(cornerRadius: 16, style: .continuous).fill(tint))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }

    static func sinceText(_ ms: Double?) -> String {
        guard let ms, ms > 0 else { return "—" }
        return Fmt.time.string(from: Date(timeIntervalSince1970: ms / 1000))
    }

    var title: String {
        switch banner.kind {
        case "core_down": L("banner.core")
        case "account_disabled": L("banner.disabled")
        case "relay_down": L("banner.relay %@", Self.sinceText(banner.since))
        case "plugin_broken": L("banner.plugin")
        case "no_claude": L("banner.claude")
        case "reopen": L("banner.reopen %lld", banner.count ?? 0)
        case "min_version": L("minv.title")
        default: banner.kind
        }
    }

    var small: String? {
        switch banner.kind {
        case "min_version": L("minv.versions %@ %@", CoreClient.appVersion, banner.min ?? "")
        case "core_down": L("banner.coreSmall")
        case "account_disabled": L("banner.disabledSmall")
        case "relay_down": L("banner.relaySmall")
        case "plugin_broken": L("banner.pluginSmall")
        case "no_claude": L("banner.claudeSmall")
        default: nil
        }
    }

    var tint: Color {
        switch banner.kind {
        case "core_down", "account_disabled", "min_version": .csDangerBg
        case "relay_down": .csChip
        default: Color(nsColor: NSColor(name: nil) { a in
            a.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua ? NSColor(white: 0.23, alpha: 1)
                : NSColor(srgbRed: 1, green: 0.95, blue: 0.82, alpha: 1)
        })
        }
    }
}
