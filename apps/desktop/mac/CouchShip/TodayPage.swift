// "Today", as on the phone: no big title, no numbers, not where the suggestions come from; "Today’s suggestions", then "Time to revisit" and "For later", each
// thing a card of its own, all of them listed and one open, the first not handled unless another was clicked. What was
// done in the last days and where the suggestions come from are not shown for now; they are kept in RecapViews.

import SwiftUI

struct TodayPage: View {
    let store: StateStore
    let route: MainRoute
    /// The one open: nobody clicked yet, one that was clicked, or none (clicked closed).
    private enum Opened: Equatable { case first, one(String), none }
    @State private var opened = Opened.first
    /// Just clicked "Turn on daily suggestions": "Reading…" at once, before the core says the job runs.
    @State private var turningOn = false
    /// Handled here: its one line with "Undo" stays while the page
    /// is open (the main window stays), in the card's place or, once it left the batch (put
    /// off, done), above the list.
    @State private var acted: [String: Acted] = [:]
    /// Handled here and its line gone after 4 seconds: not shown again while the data still lists it.
    @State private var settled: Set<String> = []
    /// A reason picked for a handled suggestion (its line says thanks).
    @State private var reasoned: Set<String> = []
    /// Which suggestions were in hand when "Not now" started thinking; once thought, the extra ones are the new ones (same as the phone)
    @State private var before: Set<String>?
    /// The new ones: light orange ground, fading back to a white card shortly
    @State private var fresh: Set<String> = []

    var body: some View {
        let t = TodayData(store.ui.main["page"].string == "today" ? store.ui.main : .null)
        ScrollViewReader { proxy in
            ScrollView { middle(t).padding(.bottom, 10) }
                .onAppear {
                    // Screenshots: one opened further down.
                    if let p = Arg.value("-CouchShipPick") { DispatchQueue.main.asyncAfter(deadline: .now() + 0.4) { proxy.scrollTo(p, anchor: .center) } }
                }
        }
        .task(id: MainRefresh.shared.tick) { store.act(["type": "requestToday"]) }
        .onAppear { if let p = Arg.value("-CouchShipPick") { opened = p == "none" ? .none : .one(p) } }   // screenshots
        .task(id: turningOn) {
            guard turningOn else { return }
            try? await Task.sleep(for: .seconds(10))
            turningOn = false
        }
    }

    /// The suggestion's project when this computer has it (no line otherwise).
    private func projectName(_ key: String?) -> String? {
        guard let key else { return nil }
        return store.ui.mini.projects.first { $0.id == key && $0.exists }?.name
    }

    private func turnOn(_ a: [String: Any]) {
        turningOn = true
        store.act(a)
    }

    /// On, today's suggestions not here yet: being made now, or when they come. Both say the same
    /// three things in the same places: on, what happens now, when it reaches the phone and
    /// where to change that.
    private func waitingCard(_ d: DailyState) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            Text(L("today.onTitle")).font(.system(size: 17, weight: .bold)).frame(maxWidth: .infinity, alignment: .leading)
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                if d.running || turningOn { Spinner() }
                // Made when the person stops, reaching the phone in the morning.
                Text(d.running || turningOn ? L("today.running") : L("today.waitStopNow")).font(.system(size: 13))
                    .fixedSize(horizontal: false, vertical: true)
            }
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Text(L("today.deliverAt %@", TimeText.time(hhmm: d.time))).font(.system(size: 12)).foregroundStyle(Color.csSecondary)
                    .fixedSize(horizontal: false, vertical: true)
                Spacer(minLength: 0)
                // where to change it, a step away (Settings › Daily suggestions).
                Button(L("today.changeTime")) { route.go("settings") }
                    .buttonStyle(.plain).font(.system(size: 12, weight: .semibold)).foregroundStyle(Color.csOrangeText).fixedSize()
            }
        }
        .padding(16).cardBox()
    }

    /// Today's batch came without suggestions: no records yesterday, or the run failed.
    private func skippedCard(_ t: TodayData) -> some View {
        let noRecords = t.notice == "no_records"
        return saying(L(noRecords ? "today.noRecords" : "today.batchFailed"), L(noRecords ? "today.noRecordsHint" : "today.batchFailedHint"))
    }

    private func saying(_ title: String, _ small: String? = nil) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(title).font(.system(size: 15, weight: .bold)).fixedSize(horizontal: false, vertical: true)
            if let small { Text(small).font(.system(size: 13)).foregroundStyle(Color.csBody).fixedSize(horizontal: false, vertical: true) }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(16).cardBox()
    }

    @ViewBuilder private func middle(_ t: TodayData) -> some View {
        // On or off goes by the setting, not by a batch having come.
        let d = DailyState(store.ui.main["daily"])
        VStack(alignment: .leading, spacing: 8) {
            // "Not now" at the title's right, with suggestions or none; off, "Turn on daily suggestions" there.
            ListHead(title: L("mini.todayHead"), trailing: AnyView(ThinkAgainPill(store: store, again: d.again, off: !d.on && !turningOn, turningOn: turningOn, turnOn: {
                turnOn(["type": "setDaily", "on": true])
            }))).padding(.top, -4)
            ThinkAgainNote(again: d.again)
            let hasToday = t.status != nil && (d.today == nil || t.day == d.today)
            // Nothing made for today, but an older day's batch still has suggestions: shown, with
            // the day it was made.
            let carried = !hasToday && d.on && t.status == "ok" && !t.suggestions.isEmpty
            if carried {
                list(t, carriedFrom: t.day)
            } else if !hasToday && !d.on && !turningOn && !d.records {
                // Conversation records "Off": the pill alone cannot turn them on, so the card says so.
                DailyOffCard(records: d.records, turnOn: turnOn)
            } else if !hasToday {
                // Off, or on and not made yet: nothing under the title ("Today's suggestions are not out yet" repeated the button).
                EmptyView()
            } else if t.status == "skipped" {
                skippedCard(t)
            } else {
                list(t, carriedFrom: nil)
            }
        }
        .animation(Motion.move, value: opened)
        .animation(Motion.move, value: acted.keys.sorted())
        .onChange(of: FreshKey(again: d.again, keys: t.suggestions.map(\.stableKey)), initial: true) { _, k in noteFresh(k) }
    }

    /// Thinking done: the ones that were not there when it started and are now come in on a light orange ground, fading back to a white card in 1.6 seconds (the phone TodayScreen's Fresh).
    /// At that moment the new batch may not have arrived yet: wait for it; after a minute stop waiting.
    private func noteFresh(_ k: FreshKey) {
        let keys = Set(k.keys)
        if k.again.thinking {
            if before == nil { before = keys }
            return
        }
        guard let had = before else { return }
        guard let last = k.again.last, last.outcome == "added", Date().timeIntervalSince(last.at) < 60 else {
            before = nil
            return
        }
        let new = keys.subtracting(had)
        if new.isEmpty { return }
        before = nil
        fresh = new
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.3) {
            withAnimation(.easeOut(duration: 1.6)) { fresh = [] }
        }
    }

    /// Which card is open: the one clicked while it is still to do, else the first suggestion that is.
    private func open(_ t: TodayData) -> String? {
        let first = t.suggestions.first { $0.taken == nil && acted[$0.stableKey] == nil }?.id
        switch opened {
        case .first: return first
        case .none: return nil
        case .one(let id):
            let handled = t.suggestions.contains { $0.id == id && ($0.taken != nil || acted[$0.stableKey] != nil) }
                || t.revisit.contains { $0.id == id && ($0.taken != nil || acted[$0.stableKey] != nil) } || acted["later:" + id] != nil
            return handled ? first : id
        }
    }

    /// The suggestions, all of them, "Time to revisit" and "For later"; `carriedFrom` is an older day's batch shown because
    /// nothing newer was made: a line above says which day.
    @ViewBuilder private func list(_ t: TodayData, carriedFrom: String?) -> some View {
        let on = open(t), ui = store.ui
        if let day = carriedFrom {
            Text(L("today.carried %@", TodaySource.dayWord(day))).font(.system(size: 13)).foregroundStyle(Color.csSecondary)
                .fixedSize(horizontal: false, vertical: true).padding(.horizontal, 8)
        }
        if t.suggestions.isEmpty { saying(L("today.none")) }
        // Lines of what left the batch (put off, done): kept above the list.
        let here = Set(t.suggestions.map(\.stableKey) + t.revisit.map(\.stableKey) + t.later.map(\.stableKey))
        ForEach(acted.filter { !here.contains($0.key) }.sorted { $0.value.at < $1.value.at }, id: \.key) { key, a in
            takenLine(key, a).transition(Motion.appear)
        }
        ForEach(t.suggestions) { s in
            let act = { (a: String) in doAct(a, s.id, s.stableKey, s.batchId, title: s.title) }
            one(s.id, on, key: s.stableKey, taken: s.taken, item: s.id, batch: s.batchId, project: s.projectKey, title: s.title, why: s.why, mine: s.cannotHelp,
                go: SuggestionGo(s, in: ui, start: { start(s.title, s.projectKey, s.id, s.stableKey, s.batchId) }, open: { route.go("task", task: $0) }, done: { act("done") }),
                act: act, detail: .suggestion(s))
        }
        if !t.revisit.isEmpty {
            ListHead(title: L("today.revisit"))
            ForEach(t.revisit) { r in
                // "Ignore" here is "remind tomorrow" (`snooze`).
                one(r.id, on, key: r.stableKey, taken: r.taken, item: r.id, batch: r.batchId, project: r.projectKey, title: r.title, why: r.note,
                    go: SuggestionGo(start: { start(r.title, r.projectKey, r.id, r.stableKey, r.batchId) }),
                    act: { doAct($0 == "ignore" ? "snooze" : $0, r.id, r.stableKey, r.batchId, title: r.title) }, detail: .revisit(r))
            }
        }
        // One handled here shows its line for 4 seconds like the others (it used to vanish with no line).
        let later = t.later.filter { !settled.contains($0.stableKey) }
        if !later.isEmpty {
            // "For later": kept until started, done or ignored; no "Later" on them.
            ListHead(title: L("today.laterHead"))
            ForEach(later) { x in
                let act = { (a: String) in doAct(a, "", x.stableKey, laterBatch, title: x.title) }
                one("later:" + x.stableKey, on, key: x.stableKey, taken: nil, item: "", batch: laterBatch, project: x.projectKey, title: x.title, why: x.why, mine: x.cannotHelp, showLater: false,
                    go: x.cannotHelp ? SuggestionGo(done: { act("done") }) : SuggestionGo(start: { start(x.title, x.projectKey, "", x.stableKey, laterBatch) }),
                    act: act, detail: .later(x, batch: laterBatch))
            }
        }
    }

    /// One card: handled, a line with "Undo" for 4 seconds (was kept); open; or three lines and a button.
    @ViewBuilder private func one(_ id: String, _ on: String?, key: String, taken: String?, item: String, batch: String, project: String?, title: String, why: String?, mine: Bool = false,
                                  showLater: Bool = true, go: SuggestionGo, act: @escaping (String) -> Void, detail: SuggestionDetail.Item) -> some View {
        Group {
            // A line with "Undo" for 4 seconds, then gone; one handled before, or elsewhere, is not listed.
            if let a = acted[key] { takenLine(key, a) }
            else if taken != nil || settled.contains(key) { EmptyView() }
            else if on == id {
                SuggestionOpen(project: projectName(project), title: title, why: why, mine: mine, showLater: showLater, go: go, act: act, close: { opened = .none }) {
                    SuggestionDetail(store: store, item: detail, project: projectName(project), go: go, act: act).environment(\.inPlace, true)
                }
            } else {
                SuggestionRow(project: projectName(project), title: title, why: why, mine: mine, go: go, act: act, showLater: showLater, rare: detail.rare) { opened = .one(id) }
            }
        }
        .padding(fresh.contains(key) ? 3 : 0)
        .background(RoundedRectangle(cornerRadius: 18, style: .continuous).fill(Color.csFresh.opacity(fresh.contains(key) ? 1 : 0)))
        .id(id)
        .transition(Motion.appear)
    }

    /// A handled suggestion's line: "Undo" takes it back; after "Ignore" the reasons.
    private func takenLine(_ key: String, _ a: Acted) -> some View {
        var shown = a
        shown.reasonSent = reasoned.contains(key)
        return ActedLine(acted: shown, undo: { undo(key, a) },
                         reason: { r in
                             store.act(["type": "dailyAction", "action": "feedback", "item_id": a.item, "stable_key": key, "batch_id": a.batch, "reason": r])
                             reasoned.insert(key)
                         })
    }

    /// The batch an action on a "For later" item names (the computer finds it by its key).
    private var laterBatch: String {
        TodayData(store.ui.main["page"].string == "today" ? store.ui.main : .null).suggestions.first?.batchId ?? "later"
    }

    /// Sent; its line with "Undo" stays in its place while the page is open.
    private func doAct(_ action: String, _ item: String, _ key: String, _ batch: String, title: String) {
        store.act(["type": "dailyAction", "action": action, "item_id": item, "stable_key": key, "batch_id": batch])
        let a = Acted(action: action == "stop_reminding" ? "never" : action, title: title, item: item, batch: batch)
        acted[key] = a
        settled.remove(key)
        DispatchQueue.main.asyncAfter(deadline: .now() + Motion.undo) {
            guard acted[key]?.at == a.at else { return }
            withAnimation(Motion.removal) { acted[key] = nil; settled.insert(key) }
        }
    }

    private func undo(_ key: String, _ a: Acted) {
        let back: String? = ["ignore": "unignore", "never": "unnever", "later": "unlater", "done": "undone"][a.action]
        if let back { store.act(["type": "dailyAction", "action": back, "item_id": a.item, "stable_key": key, "batch_id": a.batch]) }
        acted[key] = nil
        reasoned.remove(key)
    }

    /// "Start": the new task page with the project and the suggestion's words filled in; nothing starts
    /// until "Send" there (as the phone).
    private func start(_ text: String, _ project: String?, _ item: String, _ key: String, _ batch: String) {
        route.draft = NewTaskDraft(text: text, project: project, daily: DailyRef(batch: batch, item: item, key: key))
        route.go("new")
    }
}

/// "Not now" at "Today’s suggestions"'s right (as on the phone): a click asks the computer now; it turns into
/// a little spinner and "Thinking…" at once, on every phone and here alike, until the computer says it is over (`again`). Off,
/// "Turn on daily suggestions" in the same place. No word about quota anywhere.
/// What the "new light orange ground" watches: the "Not now" state and which suggestions are listed.
struct FreshKey: Equatable {
    let again: AgainLine
    let keys: [String]
}

struct ThinkAgainPill: View {
    let store: StateStore
    let again: AgainLine
    var off = false
    var turningOn = false
    var turnOn: () -> Void = {}
    @State private var asked: Date?

    var body: some View {
        let waiting = asked.map { Date().timeIntervalSince($0) < 20 && !again.endedAfter($0) } == true
        let thinking = !off && (again.thinking || waiting || turningOn)
        Group {
            if off {
                Button(L("today.turnOn")) { turnOn() }
                    .buttonStyle(PillStyle(kind: .soft, height: 28, font: 13, hPad: 13)).fixedSize()
            } else if thinking {
                HStack(spacing: 6) {
                    Spinner(size: .mini)
                    Text(L("today.againThinking")).font(.system(size: 13, weight: .semibold)).foregroundStyle(Color.csSecondary)
                }
                .padding(.horizontal, 12).frame(height: 28)
                .background(Capsule().fill(Color.csInset))
                .accessibilityElement(children: .combine)
            } else {
                Button(L("today.again")) {
                    asked = Date()
                    store.act(["type": "dailyAgain"])
                }
                .buttonStyle(PillStyle(kind: .soft, height: 28, font: 13, hPad: 13)).fixedSize()
            }
        }
        .animation(Motion.move, value: thinking)
    }
}

/// Under the title: "Nothing new this time" for 4 seconds, or why it did not work (red); nothing otherwise.
struct ThinkAgainNote: View {
    let again: AgainLine
    @State private var tick = 0

    var body: some View {
        let now = Date()
        Group {
            if let l = again.last, l.outcome == "nothing_new", now.timeIntervalSince(l.at) < 4 {
                Text(L("today.againNothing")).font(.system(size: 13)).foregroundStyle(Color.csSecondary)
                    .task { try? await Task.sleep(for: .seconds(max(0.1, 4 - now.timeIntervalSince(l.at)))); tick += 1 }
            } else if let l = again.last, l.outcome == "failed", now.timeIntervalSince(l.at) < 600 {
                Text(L("today.againFailed")).font(.system(size: 13)).foregroundStyle(Color.csRedText)
            }
        }
        .padding(.horizontal, 8)
        .id(tick)
    }
}

/// Daily suggestions off: a title, what it does and costs, the button and what clicking it does; with
/// conversation records off, the button keeps 30 days of records too (nothing to suggest from otherwise). On "Today", and
/// on Home once "Turn on daily suggestions" is clicked on its "Not now" row.
struct DailyOffCard: View {
    /// Conversation records are kept.
    let records: Bool
    let turnOn: ([String: Any]) -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text(records ? L("today.offTitle") : L("today.needsRecordsTitle")).font(.system(size: 17, weight: .bold))
                .fixedSize(horizontal: false, vertical: true)
            Text(L("today.offBody")).font(.system(size: 13)).fixedSize(horizontal: false, vertical: true)
            if records {
                Button(L("today.turnOn")) { turnOn(["type": "setDaily", "on": true]) }
                    .buttonStyle(PillStyle(kind: .primary, height: 36, font: 14))
                Text(L("today.turnOnSmall")).font(.system(size: 12)).foregroundStyle(Color.csSecondary)
                    .fixedSize(horizontal: false, vertical: true)
            } else {
                Text(L("today.needsRecords")).font(.system(size: 13, weight: .semibold))
                    .fixedSize(horizontal: false, vertical: true)
                Button(L("today.keepAndTurnOn")) { turnOn(["type": "setDaily", "on": true, "records_days": 30]) }
                    .buttonStyle(PillStyle(kind: .primary, height: 36, font: 14))
                Text(L("today.keepAndTurnOnSmall")).font(.system(size: 12)).foregroundStyle(Color.csSecondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .padding(16).cardBox()
    }
}
