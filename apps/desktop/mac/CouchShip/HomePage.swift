// Home, read from the top like the phone's: how this Mac stands in one line, Needs you (what waits for an answer, one of them open; a small heading),
// Later, New result, Running, Recent tasks (each “Task”'s own row),
// today's suggestions. A thing is there only once. Nothing moves while it is looked at (StillList). A click on an open card, a task
// or a suggestion opens it in full over the list, or its terminal on the right. With nothing at all, one “New task” card.

import SwiftUI

struct HomePage: View {
    let store: StateStore
    let route: MainRoute
    /// “Answer a few more” put away for good.
    @AppStorage("couchship.clone.betterHidden") private var betterHidden = false
    @State private var query = ""
    @FocusState private var searching: Bool
    /// Suggestions just handled here, shown at once; the lines themselves come from the
    /// computer's `taken` and stay after leaving the page.
    @State private var acted: [String: Acted] = [:]
    /// A reason picked for a handled suggestion (its line says thanks).
    @State private var reasoned: Set<String> = []
    /// What was picked is open over the list, the terminals being on the right.
    @State private var over = false
    /// The one that is open, and the rows as they stood: what comes in does not take its place, and once it is answered
    /// the one below opens (`Waiting.opened`).
    @State private var kept: (id: String?, rows: [String]) = (nil, [])
    @State private var list = StillList()
    /// “Working” opened past its first five here; back to five once the page is left.
    @State private var runOpen = false
    @State private var hold = Hold()
    @State private var held = Held()
    /// Bumped to go to what was asked for.
    @State private var toIt = 0
    /// The one that just opened: scrolled to when it is not in sight.
    @State private var toNext: String?
    /// “Turn on daily suggestions” clicked on the “Think” row: the card that turns them on, in its place.
    @State private var offOpen = false
    /// Daily suggestions just turned on here: “Thinking…” while the first batch is made.
    @State private var turning: Date?
    /// The card of the clone put away (its ×).
    @AppStorage(CloneHomeCard.key) private var cloneHidden = ""

    var body: some View {
        // Only the parts this page shows: not redrawn when the main
        // page's data or the settings change.
        let live = store.view([.shell, .cards, .tasks, .computer, .projects, .setup, .daily, .people])
        let s = held.state(live, hold)
        TimelineView(Seen.every30(Seen.shared.main)) { tl in
            let m = DecideModel(s), open = opened(m)
            let h = HomeModel(s, now: tl.date, acted: Set(acted.keys), keep: store.mergeKeeps)
            let shown = over ? HomeModel.over(route.pick, s, h) : nil
            LeftDetail(open: shown != nil, task: shown?.task, title: L("mini.todayHead"), back: { over = false }) { middle(s, m, h, open: open, now: tl.date) } detail: {
                if let shown { detail(shown, s) }
            }
            .environment(\.hold, hold)
            .onChange(of: hold.on) { _, _ in held.take(s, hold) }
            .onChange(of: [open ?? ""] + m.items.map(\.id), initial: true) { _, _ in
                // Answered, the next one opened: in sight.
                if let was = kept.id, was != open, !m.items.contains(where: { $0.id == was && $0.opens }) { toNext = open }
                kept = (open, m.items.map(\.id))
            }
            // Opened on it from elsewhere: a notification, “Main window” in the mini window, the Dock, the rail.
            .onChange(of: route.jump) { _, _ in opened() }
            // Left and come back: “Working” shows five again.
            .onDisappear { runOpen = false }
            .onChange(of: h.all.map(\.stableKey), initial: true) { _, keys in
                // Screenshots: a suggestion just handled here (「{key}:{action}」), its line with “Undo”.
                if let a = Arg.value("-CouchShipActed"), let i = a.firstIndex(of: ":"), acted.isEmpty,
                   let x = h.all.first(where: { $0.stableKey == String(a[..<i]) }), keys.contains(x.stableKey) {
                    acted[x.stableKey] = Acted(action: String(a[a.index(after: i)...]), title: x.title, item: x.id, batch: x.batchId)
                }
            }
            .onKeyPress(.upArrow) { move(m, open, -1); return .handled }
            .onKeyPress(.downArrow) { move(m, open, 1); return .handled }
        }
        .background {
            Button("") { searching = true }.keyboardShortcut("f", modifiers: .command).hidden()
        }
        .onAppear {
            // The search field takes focus only when asked (⌘F, the search page), not on opening.
            DispatchQueue.main.async { searching = route.page == "search" }
            if let q = Arg.value("-CouchShipSearch") { query = q }   // screenshots
            if let p = Arg.value("-CouchShipPick") { route.pick = p; over = !Arg.has("-CouchShipPickOnly") }   // screenshots
            if route.reopen { over = true; route.reopen = false }
            else if let id = route.card { openIfLong(id) }
        }
    }

    /// The one of the list that was clicked or gone to, else the one open before.
    private func opened(_ m: DecideModel) -> String? {
        let id = at.flatMap { id in m.items.contains { $0.id == id && $0.opens } ? id : nil }
        return Waiting.opened(id ?? kept.id, m.items, rows: kept.rows)
    }
    /// Where one is in the waiting list: a card's id, or 「win:」 and a task's.
    private var at: String? { route.card ?? route.pick.flatMap { $0.hasPrefix("task:") ? "win:" + $0.dropFirst(5) : nil } }

    private func opened() {
        query = ""
        over = false
        if let id = route.card { openIfLong(id) }
        toIt += 1
    }

    /// One whose full text is needed to answer it opens over the list, the others are whole in it.
    private func openIfLong(_ id: String) {
        guard let c = store.view([.cards]).mini.cards.first(where: { $0.id == id }), c.answerHere != true else { return }
        pick("task:" + c.taskId)
    }

    /// ↑↓ goes to the next one, also to one that opens only over the list.
    private func move(_ m: DecideModel, _ open: String?, _ by: Int) {
        let ids = m.items.map(\.id)
        guard !ids.isEmpty else { return }
        let i = at.flatMap(ids.firstIndex) ?? open.flatMap(ids.firstIndex) ?? (by > 0 ? -1 : 0)
        choose(m.items[max(0, min(ids.count - 1, i + by))])
    }

    /// Opened where it is; clicked, its terminal comes up on the right where it has one.
    private func choose(_ i: Waiting, terminal: Bool = false) {
        switch i {
        case .card(let c): (route.card, route.pick) = (c.id, nil)
        case .window(let t): (route.card, route.pick) = (nil, "task:" + t.id)
        case .person(let p): (route.card, route.pick) = (p.id, nil)
        }
        toNext = i.id
        if terminal { TerminalDock.shared.open(i.taskId) }
    }

    /// In full: a task that has a terminal comes up there, anything else over the list.
    private func pick(_ p: String) {
        route.card = nil
        route.pick = p
        let task = p.hasPrefix("task:") ? String(p.dropFirst(5)) : nil
        if let task, Terminals.shared.has(task) { over = false; TerminalDock.shared.open(task) } else { over = true }
    }

    private func hide(_ t: TaskItem) { store.act(["type": "hideTask", "task_id": t.id, "hidden": true]) }

    private func answer(_ c: Card, _ choice: String, _ reason: String?) {
        var a: [String: Any] = ["type": "answerCard", "card_id": c.id, "choice": choice]
        if let reason { a["reason"] = reason }
        store.act(a)
    }

    private var isSearching: Bool { !query.trimmingCharacters(in: .whitespaces).isEmpty }

    /// Where one is: what was picked, or the task the terminals show.
    private func lit(_ t: String) -> Bool { route.pick == "task:" + t || Terminals.shared.shown == t }

    @ViewBuilder private func middle(_ s: UIState, _ m: DecideModel, _ h: HomeModel, open: String?, now: Date) -> some View {
        let ask = AskState(raw: s.ask), later = DecideModel.later(s), lines = h.lines(acted)
        // “Working”: five, the rest after “{N} more”, opened in place (was eight and “All”).
        let running = runOpen ? h.running : Array(h.running.prefix(HomeModel.runShow))
        // Only the “Later” line over the lists: the next heading close under it.
        // Nothing above at all, or only the “Later” line: the first head sits right under the top
        // (as on the phone: with nothing waiting it used to get a section's whole space above it).
        let laterAlone = m.items.isEmpty && !ask.present
        VStack(spacing: 8) {
            SearchField(text: $query, focus: $searching)
            UsageLine(computer: s.mini.computer, noPhone: PairingState(s.setup).noPhone,
                      saidBelow: !isSearching && CloneHomeCard.noPhone(store) && CloneHomeCard.shows(store, hidden: cloneHidden),
                      trouble: StatusTrouble.of(s.banners, coreDown: store.link == .down),
                      connect: { route.go("phone") }) { route.go("usage") }
            ScrollViewReader { proxy in
                ScrollView {
                    if isSearching {
                        SearchResults(query: query, results: Search.find(query, in: s), cards: s.mini.cards) { t in
                            query = ""
                            searching = false
                            route.go("task", task: t.id)
                        }
                        .padding(.bottom, 10)
                    } else {
                        VStack(alignment: .leading, spacing: 8) {
                            // A new install's first minute or two: the computer still reads the tasks and spending from
                            // before CouchShip (`reading_past`, 2026-12-18); said, so home does not look empty. The top line stays.
                            if s.mini.computer.readingPast {
                                HStack(spacing: 8) {
                                    ProgressView().controlSize(.small)
                                    Text(L("home.readingPast")).font(.system(size: 13)).foregroundStyle(Color.csSecondary)
                                }
                                .frame(maxWidth: .infinity, alignment: .leading)
                                .padding(.vertical, 6)
                                .transition(Motion.appear)
                            }
                            if CloneHomeCard.shows(store, hidden: cloneHidden) { CloneHomeCard(store: store, route: route).stillRow("clone").transition(Motion.appear) }
                            // A small card once the clone is up: “Answer a few more, and your clone gets more like you”; closing it with the x keeps it away
                            if CloneState(store).awake, !betterHidden {
                                CloneBetterCard(open: { Task { _ = await CloneDoor.open(store, route, "more") } }, close: { withAnimation(Motion.removal) { betterHidden = true } })
                                    .transition(Motion.appear)
                            }
                            // The “Needs you” small heading, the same kind as the blocks below; this block shows only when there is something,
                            // it is the first thing on the page, right under the top line, with no big gap of its own.
                            if !laterAlone { ListHead(title: L("home.needYou"), tight: true) }
                            // A new phone asking to use this computer is something to decide too: first, since the
                            // phone is waiting right now; a click brings the dialog back.
                            if ask.present {
                                ListRow(project: nil, title: L("ask.cardTitle %@", ask.phone.isEmpty ? L("ask.aPhone") : ask.phone), line: StateLine(text: Fmt.flat(L("ask.cardLine"))), lineLines: 2)
                                    .clickCard { route.askHidden = nil }
                                    .transition(Motion.appear)
                            }
                            ForEach(m.items) { i in waitingRow(i, m, open: open, now: now).stillRow(i.id).id(i.id).transition(Motion.appear) }
                            LaterBlock(items: later, tasks: m.tasks, now: now, store: store, answer: answer, openCard: { pick("task:" + $0.taskId) })
                            // A round that finished and has not been looked at has no block of its own; it sits below, in “Recent tasks”.
                            if !running.isEmpty {
                                ListHead(title: L("home.running"), tight: laterAlone)
                                // A split-off task also says “Split off from “…””
                                ForEach(running) { t in
                                    WorkRow(task: t, state: TaskState(t, now: now), offline: store.link == .down, picked: lit(t.id), hide: { hide(t) }) { pick("task:" + t.id) }
                                        .stillRow("task:" + t.id).id("task:" + t.id).transition(Motion.appear)
                                }
                                // More than five: “{N} more”, opened in place, then “Hide” (as the “Later” line).
                                if h.running.count > HomeModel.runShow {
                                    QuietLine(text: runOpen ? L("mini.collapse") : L("home.runMore %lld", h.running.count - HomeModel.runShow), open: runOpen) {
                                        withAnimation(Motion.move) { runOpen.toggle() }
                                    }
                                }
                            }
                            // “Recent tasks”: ten (was five), by when each last began to work,
                            // each “Task”'s own row, the unseen ones with their blue dot among them; “All” to the tasks page.
                            if !h.recent.isEmpty {
                                ListHead(title: L("home.recent"), all: L("home.all"), tight: laterAlone && running.isEmpty) { route.go("tasks") }
                                ForEach(h.recent) { t in
                                    TaskListCard(t: t, m: h.tasks, store: store, picked: lit(t.id), latest: true, open: { pick("task:" + $0) }, openRuns: { key in
                                        route.go("tasks")
                                        route.tasksView = "repeat:" + key
                                    }, hide: { hide(t) })
                                    .stillRow("recent:" + t.id).id("recent:" + t.id).transition(Motion.appear)
                                }
                            }
                            let bare = m.items.isEmpty && !ask.present && later.isEmpty && h.running.isEmpty && h.recent.isEmpty && h.suggestions.isEmpty && lines.isEmpty
                            // “Today’s suggestions” has its line also with nothing in it: the way to all of
                            // them, and “Think” beside it.
                            if h.suggestions.isEmpty && lines.isEmpty && !bare { suggestHead(tight: laterAlone && running.isEmpty && h.recent.isEmpty) }
                            if !h.suggestions.isEmpty || !lines.isEmpty {
                                // “All” to “Today”, as the heads above
                                ListHead(title: L("mini.todayHead"), all: L("home.all"), tight: laterAlone && running.isEmpty && h.recent.isEmpty) { route.go("today") }
                                ForEach(lines, id: \.key) { key, a in
                                    ActedLine(acted: { var x = a; x.reasonSent = a.reasonSent || reasoned.contains(key); return x }(),
                                              undo: { undo(key, a) },
                                              reason: { r in
                                                  store.act(["type": "dailyAction", "action": "feedback", "item_id": a.item, "stable_key": key, "batch_id": a.batch, "reason": r])
                                                  reasoned.insert(key)
                                              })
                                        .transition(Motion.appear)
                                }
                                ForEach(h.suggestions) { x in
                                    SuggestionRow(project: projectName(s, x.projectKey), title: x.title, why: x.why, mine: x.cannotHelp, picked: route.pick == "sugg:" + x.stableKey,
                                                  go: SuggestionGo(x, in: s, start: { start(x) }, open: { pick("task:" + $0) }, done: { doAct("done", x) }),
                                                  act: { doAct($0, x) }, rare: x.cannotHelp ? nil : .done) { pick("sugg:" + x.stableKey) }
                                        .stillRow("sugg:" + x.stableKey).id("sugg:" + x.stableKey).transition(Motion.appear)
                                }
                            }
                            if bare { newTaskCard }
                        }
                        .padding(.bottom, 10)
                        .stillList(list, looks: looks(m, h, ask: ask.present, open: open, running: Array(running), acted: lines.map(\.key)))
                        .id("home.top")
                    }
                }
                .scrollIndicators(.automatic)
                .onChange(of: toIt) { _, _ in
                    guard !isSearching else { return }
                    DispatchQueue.main.asyncAfter(deadline: .now() + 0.1) { land(proxy, m) }
                }
                // Gone to with ↑↓, or open after an answer: in sight, with as little movement as that takes.
                .onChange(of: toNext) { _, id in
                    guard let id, !isSearching else { return }
                    toNext = nil
                    DispatchQueue.main.async { withAnimation(Motion.move) { proxy.scrollTo(id) } }
                }
                .onAppear { DispatchQueue.main.asyncAfter(deadline: .now() + 0.2) { if let p = route.pick { proxy.scrollTo(p) } else if route.card != nil { land(proxy, m) } } }
            }
        }
    }

    /// Every row in a column from top to bottom and what it looks like (`StillList`: where the user is looking does not move). A new block must register its rows here.
    private func looks(_ m: DecideModel, _ h: HomeModel, ask: Bool, open: String?, running: [TaskItem], acted: [String]) -> [String] {
        var l: [String] = CloneHomeCard.shows(store, hidden: cloneHidden) ? ["clone"] : []
        if ask { l.append("ask") }
        l += m.items.map { $0.look(open: open == $0.id) }
        l += running.map { "task:" + $0.id }
        l += h.recent.map { "recent:" + $0.id }
        l += acted.map { "acted:" + $0 }
        l += h.suggestions.map { "sugg:" + $0.stableKey }
        return l
    }

    /// To what was asked for, else to the top.
    private func land(_ proxy: ScrollViewProxy, _ m: DecideModel) {
        withAnimation(Motion.move) {
            if let id = route.card, id != m.items.first?.id, m.items.contains(where: { $0.id == id }) { proxy.scrollTo(id, anchor: .top) } else { proxy.scrollTo("home.top", anchor: .top) }
        }
    }

    @ViewBuilder private func waitingRow(_ i: Waiting, _ m: DecideModel, open: String?, now: Date) -> some View {
        let id = i.id, picked = at == id || lit(i.taskId)
        let whole = { pick("task:" + i.taskId) }
        switch i {
        case .card(let c):
            let task = m.tasks[c.taskId]
            let put = { store.act(["type": "cardLater", "card_id": c.id, "later": true]) }
            Group {
                if c.isGone && c.sending != .expired { GoneLine(card: c, task: task) }
                else if c.isHanded { HandedLine(card: c, task: task) }
                else if open == id || c.answeredHere || c.sending == .expired {
                    // Cards that must be opened to answer are spread out too: they write what is asked, and “Answer” opens that task like clicking the card
                    OpenCard(card: c, task: task, answer: { answer(c, $0, $1) }, openTask: whole, putOff: put, go: whole)
                } else {
                    CardRow(card: c, task: task, picked: picked) { if c.opensHere { choose(i, terminal: true) } else { whole() } }
                }
            }
            .contextMenu {
                Button(L("btn.open"), action: whole)
                if c.canPutOff { Button(L("decide.later"), action: put) }
            }
        case .window(let t):
            InWindowCard(task: t, now: now, store: store, open: open == id, picked: picked, openTask: whole) { choose(i, terminal: true) }
                .contextMenu {
                    Button(L("btn.open"), action: whole)
                    Button(L("decide.later")) { store.act(["type": "windowAct", "task_id": t.id, "action": "later"]) }
                }
        case .person(let p):
            // A contact's: opened in place; its button goes to the matter on “Contact”.
            let go = { route.openPerson(p.peer, sub: p.askId.map { "ask:" + $0 } ?? p.draftId.map { "give:" + $0 }) }
            let put = p.kind == "contact" ? nil : { withAnimation(Motion.move) { PersonLater.put(p, true) } }
            PersonCardView(store: store, card: p, open: open == id, picked: picked, toggle: { choose(i) }, go: go, putOff: put)
                .contextMenu {
                    Button(L("btn.open"), action: go)
                    if let put { Button(L("decide.later"), action: put) }
                }
        }
    }

    /// Nothing to see to (new install, or all done; as on the phone): not one bare sentence. Just
    /// installed, “Getting started” first; then a grey line saying so and “New task”, then what is there: the
    /// projects lately used (a click starts a new task in it), “Time to revisit” (the same as on “Today”), the tasks done lately (a
    /// click opens it to carry on), and “Think” — with daily suggestions off, the way to turn them on first. Each in Home's
    /// own head and rows.
    private var newTaskCard: some View {
        let s = store.ui
        let projects = s.mini.projects.filter(\.exists).sorted { ($0.lastUsed ?? .distantPast) > ($1.lastUsed ?? .distantPast) }.prefix(5)
        let revisits = TodayData(.obj(["batch": s.mini.daily?.batch ?? .null])).revisit.filter { $0.taken == nil }.prefix(3)
        let prefs = Prefs(s.settings)
        // Tasks from before CouchShip don't tick “Start a first task”.
        return VStack(alignment: .leading, spacing: 8) {
            FirstStepsCard(phone: !PairingState(s.setup).phones.isEmpty, task: s.mini.tasks.contains { !$0.history }, daily: prefs.daily,
                           connect: { route.go("phone") }, newTask: { route.go("new") }, turnOn: { route.go("today") })
                .padding(.bottom, 4)
            Text(L("home.emptyTitle")).font(.system(size: 13)).foregroundStyle(Color.csSecondary)
                .frame(maxWidth: .infinity).padding(.top, 4)
            Button(L("home.emptyButton")) { route.go("new") }.buttonStyle(PillStyle(kind: .primary, height: 40, font: 14))
            if !projects.isEmpty {
                ListHead(title: L("home.fromProject"))
                ForEach(Array(projects)) { p in
                    let last = s.mini.tasks.filter { $0.project == p.name }.max { ($0.lastActivity ?? .distantPast) < ($1.lastActivity ?? .distantPast) }
                    ListRow(project: nil, time: (last?.lastActivity ?? p.lastUsed).map(Fmt.dayTime), title: p.name,
                            line: last.map { StateLine(text: L("home.lastIn %@", $0.title)) })
                        .clickCard {
                            route.draft = NewTaskDraft(text: "", project: p.id)
                            route.go("new")
                        }
                }
            }
            if !revisits.isEmpty {
                // As on “Today”: a click opens the new task page with it written in (nothing starts until “Send”).
                ListHead(title: L("today.revisit"))
                ForEach(Array(revisits)) { r in
                    ListRow(project: projectName(s, r.projectKey), title: r.title, line: r.note.map { StateLine(text: $0) }, lineLines: 2)
                        .clickCard {
                            route.draft = NewTaskDraft(text: r.title, project: r.projectKey, daily: DailyRef(batch: r.batchId, item: r.id, key: r.stableKey))
                            route.go("new")
                        }
                        .transition(Motion.appear)
                }
            }
            // “3 finished recently” gone: with any task the home page has “Recent tasks”.
            suggestHead(tight: true)
            .padding(.top, 6)
            .transition(Motion.appear)
        }
        .animation(Motion.removal, value: revisits.map(\.id))
    }

    /// “Today’s suggestions  All” with nothing under it, and “Think”; with daily suggestions off, the way to turn them on first.
    @ViewBuilder private func suggestHead(tight: Bool) -> some View {
        let s = store.ui, prefs = Prefs(s.settings), all = { route.go("today") }
        VStack(alignment: .leading, spacing: 8) {
            if prefs.daily || turning.map({ Date().timeIntervalSince($0) < 20 }) == true {
                // The same “Think” as “Today” at its title's right.
                let again = AgainLine(s.mini.daily?.again ?? .null)
                ListHead(title: L("mini.todayHead"), all: L("home.all"), tight: tight, act: all, trailing: AnyView(ThinkAgainPill(store: store, again: again, turningOn: turning.map { Date().timeIntervalSince($0) < 20 } == true)))
                ThinkAgainNote(again: again)
            } else if offOpen {
                // “Turn on daily suggestions”: the same card as on “Today”, what it reads and costs said first
                // (off, the turn-on comes first, then it thinks at once — turning on makes the first batch now).
                DailyOffCard(records: prefs.retentionDays > 0) { a in
                    withAnimation(Motion.move) { turning = Date() }
                    store.act(a)
                }
            } else {
                ListHead(title: L("mini.todayHead"), all: L("home.all"), tight: tight, act: all, trailing: AnyView(ThinkAgainPill(store: store, again: AgainLine(.null), off: true) { withAnimation(Motion.move) { offOpen = true } }))
            }
        }
    }

    @ViewBuilder private func detail(_ what: HomeModel.Over, _ s: UIState) -> some View {
        switch what {
        case .task(let id):
            TaskDetailView(store: store, taskId: id, card: DecideModel.shown(id, s), openUsage: { route.openUsage(id) }, openBackground: { route.openBackground($0) },
                           // A task no longer in the list has no window to write to.
                           bottom: s.mini.tasks.contains { $0.id == id } ? AnyView(Composer(store: store, taskId: id)) : nil)
                .id(id)
        case .suggestion(let x):
            SuggestionDetail(store: store, item: .suggestion(x), project: projectName(s, x.projectKey),
                             go: SuggestionGo(x, in: s, start: { start(x) }, open: { pick("task:" + $0) }, done: { doAct("done", x) }), act: { doAct($0, x) })
        }
    }

    private func projectName(_ s: UIState, _ key: String?) -> String? {
        guard let key else { return nil }
        return s.mini.projects.first { $0.id == key && $0.exists }?.name
    }

    /// A suggestion handled here: sent, and its line with “Undo” stays.
    private func doAct(_ action: String, _ x: Suggestion) {
        store.act(["type": "dailyAction", "action": action, "item_id": x.id, "stable_key": x.stableKey, "batch_id": x.batchId])
        if route.pick == "sugg:" + x.stableKey { route.pick = nil; over = false }
        let a = Acted(action: action, title: x.title, item: x.id, batch: x.batchId)
        withAnimation(Motion.move) { acted[x.stableKey] = a }
        // “Done… · Undo” stays 4 seconds, fades out, then collapses smoothly (ignored items used to stay until the next day)
        let key = x.stableKey
        DispatchQueue.main.asyncAfter(deadline: .now() + Motion.undo) {
            if acted[key]?.at == a.at { withAnimation(Motion.removal) { acted[key] = nil } }
        }
    }

    private func undo(_ key: String, _ a: Acted) {
        let back: String? = ["ignore": "unignore", "never": "unnever", "later": "unlater", "done": "undone"][a.action]
        if let back { store.act(["type": "dailyAction", "action": back, "item_id": a.item, "stable_key": key, "batch_id": a.batch]) }
        withAnimation(Motion.move) { acted[key] = nil }
        reasoned.remove(key)
    }

    /// “Start”: the new task page filled in, as on “Today” (nothing starts until “Send”).
    private func start(_ x: Suggestion) {
        route.draft = NewTaskDraft(text: x.title, project: x.projectKey, daily: DailyRef(batch: x.batchId, item: x.id, key: x.stableKey))
        route.go("new")
    }
}

/// What Home lists besides what waits, and what opens over it.
struct HomeModel {
    /// How many of “Working” show before “{N} more” (the phone's `RUN_SHOW`; was eight and “All”);
    /// “Needs input” is all there.
    static let runShow = 5
    let running: [TaskItem]
    // A round that finished and has not been looked at has no block of its own; it is in `recent`, the card with the blue dot.
    /// “Recent tasks”: under “Working”, by when each last began to work
    /// (“Task”'s own order), the latest first, ten of them (was five); not one already waiting on the person or in
    /// “Working”. The unseen ones are among them (“Unread” is no block of its own any more), and once seen stay where they
    /// are, the blue dot gone: being seen does not change when one last began to work. Each is “Task”'s own row, drawn as there
    /// (`TaskListCard`: as on “Task”, not a look of its own; what runs by itself folded the same).
    let recent: [TaskItem]
    /// “Task”'s own model, for drawing those rows as “Task” does.
    let tasks: TasksModel
    static let recentCap = 10
    /// Today's suggestions not handled yet (the mini window's own batch: no request needed).
    let suggestions: [Suggestion]
    /// The suggestions of the batch, handled ones included (their lines).
    let all: [Suggestion]

    /// Merges pressed here (`StateStore.mergeKeeps`): still in “Saved” while the window is at them.
    let keep: Set<String>

    init(_ s: UIState, now: Date = .now, acted: Set<String> = [], keep: Set<String> = []) {
        self.keep = keep
        running = TaskOrder.running(s, keep: keep)
        tasks = TasksModel(s, now: now, keep: keep)
        // What waits on the person (a card, or a window's own dialog; put off counts) is up there already: not twice.
        // All of “Working”, those after “{N} more” too: not again in “Recent tasks”.
        // Only what is really listed above: a card ignored from “Later” is in no list, its task
        // was left nowhere on home (it had been counted as shown); now it is among “Recent tasks” like any other.
        let shown = Set(running.map(\.id)).union(DecideModel(s).items.map(\.taskId)).union(DecideModel.later(s).map(\.taskId))
        // By when each last began to work, “Task”'s own order (`TaskOrder.list`: by when each was
        // started, a window still being talked to was pushed off by the ones opened after it).
        // Tasks from before CouchShip are listed too, by their last words like any other (2026-12-18,
        // , was left out from 12-08: a new install's home showed one task).
        recent = Array(tasks.rows.filter { !shown.contains($0.id) }.prefix(Self.recentCap))
        all = TodayData(.obj(["batch": s.mini.daily?.batch ?? .null])).suggestions
        suggestions = all.filter { $0.taken == nil && !acted.contains($0.stableKey) }
    }

    /// The lines of the handled suggestions: drawn from the computer's `taken`, as on
    /// “Today”, so they are still there after leaving Home and coming back, and can be taken back; one
    /// just handled here shows at once, before the computer says so. In the batch's order; one
    /// handled here that has left the batch (put off) after them.
    func lines(_ acted: [String: Acted]) -> [(key: String, value: Acted)] {
        var out: [(key: String, value: Acted)] = []
        // Only the ones handled here a moment ago (the line goes after 4 seconds, everywhere);
        // one handled earlier or elsewhere is simply not listed any more.
        for x in all {
            if let a = acted[x.stableKey] { out.append((x.stableKey, a)) }
        }
        let inBatch = Set(all.map(\.stableKey))
        for (k, a) in acted.sorted(by: { $0.value.at < $1.value.at }) where !inBatch.contains(k) {
            out.append((k, a))
        }
        return out
    }

    /// What is open over the list: what was picked, while it is there.
    enum Over: Equatable {
        case task(String), suggestion(Suggestion)
        var task: String? { if case .task(let id) = self { id } else { nil } }
    }

    static func over(_ pick: String?, _ s: UIState, _ h: HomeModel) -> Over? {
        guard let p = pick else { return nil }
        if p.hasPrefix("task:") {
            let id = String(p.dropFirst(5))
            return s.mini.tasks.contains { $0.id == id } || s.mini.cards.contains { $0.taskId == id } ? .task(id) : nil
        }
        return h.suggestions.first { "sugg:" + $0.stableKey == p }.map(Over.suggestion)
    }
}

extension Mini {
    /// The version a merged task would go out with.
    func release(of t: TaskItem) -> Card? {
        cards.first { $0.kind == "release" && $0.isOpen && ($0.taskId == t.id || ($0.items ?? []).contains { $0.taskId == t.id }) }
    }
}

/// “Getting started” (as the phone's `FirstSteps`): just installed, a small list on Home, one step
/// ticked as it is done, gone for good once all are. On the Mac the first step is the phone (this computer is here
/// already): Connect phone, Start the first task, Answer once on the phone “Allow” (the Mac sees a card answered on a phone go by, `FirstSteps.note`),
/// Turn on daily suggestions. A click on one not done does it; the next one to do says how in a small line.
struct FirstStepsCard: View {
    let phone: Bool
    let task: Bool
    let daily: Bool
    let connect: () -> Void
    let newTask: () -> Void
    let turnOn: () -> Void
    @AppStorage(FirstSteps.answeredKey) private var answered = false
    @AppStorage(FirstSteps.doneKey) private var allDone = false

    private struct Step: Identifiable {
        let id: String
        let done: Bool
        let go: (() -> Void)?
    }

    var body: some View {
        let steps = [Step(id: "phone", done: phone, go: connect), Step(id: "task", done: task, go: newTask),
                     Step(id: "answer", done: answered, go: nil), Step(id: "daily", done: daily, go: turnOn)]
        let finished = steps.allSatisfy(\.done)
        Group {
            if !allDone && !finished {
                let next = steps.first { !$0.done }?.id
                VStack(alignment: .leading, spacing: 2) {
                    Text(L("home.firstTitle")).font(.system(size: 15, weight: .bold)).foregroundStyle(Color.csText)
                        .accessibilityAddTraits(.isHeader).padding(.bottom, 6)
                    ForEach(steps) { x in row(x, next: x.id == next) }
                }
                .padding(.horizontal, 16).padding(.vertical, 14)
                .frame(maxWidth: .infinity, alignment: .leading)
                .cardBox()
                .transition(Motion.appear)
            }
        }
        .animation(Motion.removal, value: finished)
        // All done: written down once, so it never comes back (a phone taken away later does not bring it back either).
        .onChange(of: finished, initial: true) { _, all in if all { allDone = true } }
    }

    @ViewBuilder private func row(_ x: Step, next: Bool) -> some View {
        let press = x.done ? nil : x.go
        let line = HStack(alignment: .top, spacing: 10) {
            Image(systemName: x.done ? "checkmark.circle.fill" : "circle").font(.system(size: 17))
                .foregroundStyle(x.done ? Color.csGreen : Color.csFaint).frame(width: 20).padding(.top, 1)
                .contentTransition(.symbolEffect(.replace))
            VStack(alignment: .leading, spacing: 2) {
                Text(L("home.first_" + x.id)).font(.system(size: 14, weight: next ? .semibold : .regular))
                    .foregroundStyle(x.done ? Color.csSecondary : Color.csText).fixedSize(horizontal: false, vertical: true)
                if next {
                    Text(L("home.first_" + x.id + "Hint")).font(.system(size: 12)).foregroundStyle(Color.csSecondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            if press != nil {
                Image(systemName: "chevron.right").font(.system(size: 11, weight: .semibold)).foregroundStyle(Color.csSecondary).padding(.top, 3)
            }
        }
        .padding(.vertical, 6).contentShape(Rectangle())
        if let press {
            Button(action: press) { line }.buttonStyle(.plain).hoverable(radius: 8)
                .accessibilityValue(x.done ? L("home.firstDone") : "")
        } else {
            line.accessibilityElement(children: .combine).accessibilityValue(x.done ? L("home.firstDone") : "")
        }
    }
}

/// What “Getting started” keeps on this Mac.
@MainActor enum FirstSteps {
    static let answeredKey = "couchship.first.answered"
    static let doneKey = "couchship.first.done"

    /// A card answered on a phone went by (`sending: phone`): “Answer once on the phone” is done.
    static func note(_ s: UIState) {
        let d = UserDefaults.standard
        guard !d.bool(forKey: answeredKey), !d.bool(forKey: doneKey), s.mini.cards.contains(where: { $0.sending == .phone }) else { return }
        d.set(true, forKey: answeredKey)
    }
}


/// “Answer a few more, and your clone gets more like you” on the home page once it is there: the waking asks little; this asks a few more.
struct CloneBetterCard: View {
    let open: () -> Void
    let close: () -> Void
    var body: some View {
        HStack(spacing: 12) {
            Button(action: open) {
                HStack(spacing: 10) {
                    Image(systemName: "sparkles").font(.system(size: 15)).foregroundStyle(Color.csOrangeText)
                    Text(L("home.cloneBetter")).font(.system(size: 14, weight: .semibold)).foregroundStyle(Color.csText)
                    Spacer(minLength: 6)
                    RowChevron()
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            Button(action: close) { Image(systemName: "xmark").font(.system(size: 11, weight: .semibold)).foregroundStyle(Color.csFaint) }
                .buttonStyle(.plain).help(L("clone.cardClose")).accessibilityLabel(L("clone.cardClose"))
        }
        .padding(.horizontal, 16).frame(minHeight: 48)
        .cardBox()
        .accessibilityIdentifier("home.cloneBetter")
    }
}
