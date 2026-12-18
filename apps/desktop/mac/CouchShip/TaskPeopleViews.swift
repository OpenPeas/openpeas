import AppKit
import SwiftUI

// How people in a task look on the computer:
// the "People" group in "···" and in the task card's right-click, people's bubbles and matter cards in the conversation, the list and hints for a leading @ in the writing box. Only on the conversation page of a task without a terminal;
// the real terminal on the right gets nothing added (the plugin's @ path already covers it). The data comes only from the background's `people.task.view`; the rules are in TaskPeople.swift.

/// What a task's page has of the people, fetched per task (`people.task.view`) and fetched again when someone's
/// conversation or the window's people change.
@MainActor
@Observable
final class TaskPeopleBook {
    static let shared = TaskPeopleBook()
    private(set) var views: [String: TaskPeopleView] = [:]
    /// What I asked for each window last (the people part's revisions): asked again only when it moved.
    private var asked: [String: String] = [:]
    /// "Let Claude continue" clicked here: by matter, `going` → `done` / `failed` / `later`.
    var went: [String: String] = [:]
    /// A short line under the box: nothing kept ("That wasn’t saved. Try again"), someone taken out of this window.
    var note: (task: String, text: String, at: Date)?
    /// "Change" on a card: the cursor goes into the task's message box (said to Claude there).
    var focusTick = 0

    /// Read again when `key` (who is here, the contacts' revisions) moved.
    func load(_ store: StateStore, task: TaskItem, key: String) async {
        // Screenshots and the layout sweep: the fake core answers no action (scripts/scenarios_taskpeople.py).
        let shot = store.people["_task"][task.id]
        if !shot.isNull {
            views[task.id] = TaskPeopleView(shot)
            return
        }
        guard asked[task.id] != key else { return }
        asked[task.id] = key
        guard let r = await Self.ask(store, ["type": "people.task.view", "task_id": task.id, "project": task.project]),
              r["ok"].bool == true else { return }
        views[task.id] = TaskPeopleView(r)
    }

    func forget(_ task: String) { asked[task] = nil }

    static func ask(_ store: StateStore, _ a: [String: Any]) async -> JSON? {
        guard let body = try? JSONSerialization.data(withJSONObject: a),
              let r = try? await store.client.action(json: body),
              let data = try? JSONSerialization.data(withJSONObject: r) else { return nil }
        return try? JSONDecoder().decode(JSON.self, from: data)
    }

    /// Adds someone to this window or its project, or takes them out; nothing kept says so under the box.
    func set(_ store: StateStore, task: TaskItem, peer: String, on: Bool, project: Bool, name: String) {
        var a: [String: Any] = ["type": "people.task", "task_id": task.id, "project": task.project, "peer": peer, "on": on,
                                "scope": project ? "project" : "window"]
        if project, let id = store.ui.mini.projects.first(where: { $0.name == task.project })?.id { a["project_id"] = id }
        Task {
            let r = await Self.ask(store, a)
            forget(task.id)
            if r?["ok"].bool != true {
                note = (task.id, L("p.tp.ask.notSaved"), Date())
            } else if !on, !project, r?["same"].bool != true {
                note = (task.id, L("p.task.people.removed %@", name), Date())
            }
        }
    }

    /// "Let Claude continue": what they handed over goes to this window's Claude (`ask.run continue_in_task`).
    func goOn(_ store: StateStore, task: String, ask: String) {
        went[ask] = "going"
        Task {
            let r = await Self.ask(store, ["type": "people.ask.run", "what": "continue_in_task", "ask_id": ask, "task_id": task])
            if r?["later"].bool == true { went[ask] = "later"; return }
            let ok = r?["ok"].bool == true && ["ok", "done", nil].contains(r?["result"]["outcome"].string)
            went[ask] = ok ? "done" : "failed"
        }
    }
}

extension EnvironmentValues {
    /// The store, for a task card's right-click "People ›" (the mini window has none: no menu there).
    @Entry var peopleStore: StateStore? = nil
    /// Opens a person's conversation on "Contacts".
    @Entry var openPerson: ((String) -> Void)? = nil
    /// Opens one matter's page on "Contacts" (person, matter): "Review", "Reply" go there.
    @Entry var openMatter: ((String, String) -> Void)? = nil
}

/// Names of the people this task's page deals with: my contacts' names as the list shows them.
@MainActor
enum TaskPeopleNames {
    static func of(_ s: PeopleState) -> (String) -> String {
        let by = Dictionary(s.contacts.map { ($0.id, $0.shown) }, uniquingKeysWith: { a, _ in a })
        return { by[$0] ?? L("p.tp.ask.someone") }
    }
}

/// The people's rows of a task's conversation, as the book has them now.
@MainActor
enum TaskPeopleRows {
    static func of(_ store: StateStore, task: String) -> [TalkRow] {
        guard let v = TaskPeopleBook.shared.views[task] else { return [] }
        let name = TaskPeopleNames.of(PeopleState(store.people))
        let titles = Dictionary(v.asks.map { ($0.askId, $0.title) }, uniquingKeysWith: { a, _ in a })
        let said: [TalkRow] = v.talk.map { t in
            .said(peer: t.peer, line: t.line, label: TaskCards.sayLabel(t.line, name: name(t.peer), title: t.line.askId.flatMap { titles[$0] }))
        }
        return said + TaskCards.cards(v, name: name, went: TaskPeopleBook.shared.went).map { .card($0) }
    }

    /// When to read the window's people again: who is here, and every contact's conversation revision.
    static func key(_ store: StateStore, task: TaskItem) -> String {
        let s = PeopleState(store.people)
        return task.people.map { $0.peer + $0.scope }.joined(separator: ",") + "|" + s.contacts.map { "\($0.rev)" }.joined(separator: ",")
    }
}

// ================================================================ "People" in a menu

/// The group "People": a row a person (open their conversation, take them out), "Add someone"
/// with my contacts not here yet, each asking "Just this window" or "Whole project". The same in the conversation's "···" and in
/// a task card's right-click (a task open in its terminal has no conversation page here).
struct TaskPeopleItems: View {
    let store: StateStore
    let task: TaskItem
    @Environment(\.openPerson) private var openPerson
    @Environment(\.openAddContact) private var openAdd

    var body: some View {
        let s = PeopleState(store.people)
        let name = TaskPeopleNames.of(s)
        let here = task.people
        let inside = Set(here.map(\.peer))
        let real = s.contacts.filter { !$0.gone }
        let left = real.filter { !inside.contains($0.id) }
        ForEach(here, id: \.peer) { h in
            let n = name(h.peer)
            Menu(n + "    " + L(h.scope == "project" ? "p.task.people.allProject" : "p.task.people.here")) {
                if let openPerson { Button(L("p.mac.goTalk %@", n)) { openPerson(h.peer) } }
                if h.scope == "project" {
                    Section(L("p.task.people.removeWhere %@", n)) {
                        Text(L("p.task.people.removeNote %@", n))
                        Button(L("p.task.people.removeHere")) { TaskPeopleBook.shared.set(store, task: task, peer: h.peer, on: false, project: false, name: n) }
                        Button(L("p.task.people.removeAll")) { TaskPeopleBook.shared.set(store, task: task, peer: h.peer, on: false, project: true, name: n) }
                    }
                } else {
                    Button(L("p.task.people.remove")) { TaskPeopleBook.shared.set(store, task: task, peer: h.peer, on: false, project: false, name: n) }
                }
            }
        }
        Menu(L("p.task.people.add")) {
            if left.isEmpty {
                Text(L(real.isEmpty ? "p.task.people.none" : "p.task.people.allHere"))
                if let openAdd { Button(L("p.tp.ask.addContact") + "…") { openAdd() } }
            } else {
                Section(L("p.task.people.addNote")) {
                    ForEach(left) { c in
                        Menu(c.shown) {
                            Section(L("p.task.people.where %@", c.shown)) {
                                Text(L("p.task.people.whereNote %@", c.shown))
                                Button(L("p.task.people.onlyHere")) { TaskPeopleBook.shared.set(store, task: task, peer: c.id, on: true, project: false, name: c.shown) }
                                if !task.project.isEmpty {
                                    Button(L("p.task.people.allProject")) { TaskPeopleBook.shared.set(store, task: task, peer: c.id, on: true, project: true, name: c.shown) }
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    /// Whether the group is there at all: contacts are on this computer (no phone connected, nothing to add).
    static func shown(_ store: StateStore) -> Bool { PeopleState(store.people).ready }
}

/// "People ›" in a task card's right-click.
struct TaskPeopleSubmenu: View {
    let task: TaskItem
    @Environment(\.peopleStore) private var store
    var body: some View {
        if let store, TaskPeopleItems.shown(store) {
            Menu(L("p.task.people.title")) { TaskPeopleItems(store: store, task: task) }
        }
    }
}

extension EnvironmentValues {
    /// "Add contact" on "Contacts".
    @Entry var openAddContact: (() -> Void)? = nil
}

// ================================================================ in the conversation

/// What the conversation carries of the people, woven in by time (TaskCards.weave).
enum TalkRow: Equatable, Identifiable {
    case said(peer: String, line: ChatLine, label: String)
    case card(MatterCard)
    var id: String {
        switch self {
        case .said(_, let l, _): "p:" + l.id
        case .card(let c): "c:" + c.id
        }
    }
    var at: Double {
        switch self {
        case .said(_, let l, _): l.at
        case .card(let c): c.at
        }
    }
    var isCard: Bool { if case .card = self { true } else { false } }
}

/// One of the people's rows: their words on the left, white, with their picture;
/// mine to them on the right with mine; the grey line over each says who and on which matter.
struct TalkRowView: View {
    let row: TalkRow
    let store: StateStore
    let task: String
    @Environment(\.openPerson) private var openPerson

    var body: some View {
        let s = PeopleState(store.people)
        switch row {
        case let .said(peer, l, label):
            let p = s.person(peer)
            let mine = l.mine
            VStack(alignment: mine ? .trailing : .leading, spacing: 4) {
                Text(label).font(.system(size: 12)).foregroundStyle(Color.csSecondary).lineLimit(1)
                HStack(alignment: .top, spacing: 8) {
                    if mine {
                        Spacer(minLength: 40)
                        bubble(l, mine: true)
                        PeopleFace(path: nil, image: CloneFace.shared.image, name: CloneState(store).owner, email: PeopleState(store.people).myEmail, size: 28)
                    } else {
                        PeopleFace(path: p?.face, name: p?.shown ?? "", email: p?.email, size: 28)
                        bubble(l, mine: false)
                        Spacer(minLength: 40)
                    }
                }
                if mine, let sw = ChatView.stateWords(l, name: p?.shown ?? "") {
                    Text(sw.0).font(.system(size: 12)).foregroundStyle(sw.bad ? Color.csRedText : Color.csSecondary)
                }
            }
            .frame(maxWidth: .infinity, alignment: mine ? .trailing : .leading)
        case .card(let c):
            MatterCardView(card: c, store: store, task: task, face: s.person(c.peer))
        }
    }

    private func bubble(_ l: ChatLine, mine: Bool) -> some View {
        Text(l.text ?? (l.files.first.map { L("p.contacts.lastFile %@", $0.name) } ?? ""))
            .font(.system(size: 15)).lineSpacing(2.5).textSelection(.enabled)
            .padding(.horizontal, 14).padding(.vertical, 9)
            .background(RoundedRectangle(cornerRadius: 17, style: .continuous).fill(mine ? Color.csMine : Color.csCard))
            .overlay(RoundedRectangle(cornerRadius: 17, style: .continuous).strokeBorder(mine ? Color.clear : Color.csLine, lineWidth: 1))
            .fixedSize(horizontal: false, vertical: true)
    }
}

/// A matter's card: folded to one white line while nothing waits on me; open and orange when it does
/// (waiting for you to send, Ready for your review, not accepted by them); "Let Claude continue" once I took it.
struct MatterCardView: View {
    let card: MatterCard
    let store: StateStore
    let task: String
    let face: Person?
    @Environment(\.openPerson) private var openPerson
    @Environment(\.openMatter) private var openMatter

    var body: some View {
        let open = { if let openPerson { openPerson(card.peer) } }
        VStack(alignment: .leading, spacing: 7) {
            if let h = card.head { Text(h).font(.system(size: 13, weight: .semibold)).foregroundStyle(Color.csOrangeText) }
            HStack(spacing: 6) {
                if let p = card.progress { ProgressRing(done: p.done, total: p.total) }
                PeopleFace(path: face?.face, name: face?.shown ?? "", email: face?.email, size: 18)
                Text(card.sub).font(.system(size: 12.5)).foregroundStyle(Color.csSecondary).lineLimit(1)
                Spacer(minLength: 0)
                if !card.open { Image(systemName: "chevron.right").font(.system(size: 11, weight: .semibold)).foregroundStyle(Color.csSecondary) }
            }
            Text(card.title).font(.system(size: 15, weight: .semibold)).fixedSize(horizontal: false, vertical: true)
            if card.open {
                if let b = card.body { Text(b).font(.system(size: 14)).fixedSize(horizontal: false, vertical: true) }
                if let n = card.items, n > 0 {
                    Text(L("p.tp.ask.howDone") + "  |  " + L("p.tp.ask.nItems %@", "\(n)")).font(.system(size: 13)).foregroundStyle(Color.csSecondary)
                }
                ForEach(card.small, id: \.self) { Text($0).font(.system(size: 12)).foregroundStyle(Color.csSecondary).fixedSize(horizontal: false, vertical: true) }
                if !card.acts.isEmpty {
                    HStack(spacing: 8) {
                        ForEach(card.acts, id: \.act) { b in
                            Button(b.label) { press(b.act) }
                                .buttonStyle(PillStyle(kind: b.main ? .primary : .soft, height: 32, font: 13.5)).fixedSize()
                        }
                    }
                    .padding(.top, 2)
                }
            }
            if card.elsewhere {
                Button(L("p.task.people.elsewhere"), action: open).buttonStyle(.plain).font(.system(size: 12.5)).foregroundStyle(Color.csSecondary)
            }
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(RoundedRectangle(cornerRadius: 14, style: .continuous).fill(card.warm ? Color.csOrange.opacity(0.10) : Color.csCard))
        .overlay(RoundedRectangle(cornerRadius: 14, style: .continuous).strokeBorder(card.warm ? Color.csOrangeText.opacity(0.35) : Color.csLine, lineWidth: 1))
        .contentShape(Rectangle())
        .onTapGesture { if !card.open { open() } }
    }

    private func press(_ a: MatterCard.Act) {
        switch a {
        case .send:
            guard let d = card.draftId else { return }
            Task {
                let r = await TaskPeopleBook.ask(store, ["type": "people.ask.send", "draft_id": d])
                TaskPeopleBook.shared.forget(task)
                if r?["ok"].bool != true { TaskPeopleBook.shared.note = (task, L("p.tp.ask.notSaved"), Date()) }
            }
        case .edit:
            // "Change" in the window: said to Claude in the box.
            TaskPeopleBook.shared.focusTick += 1
        case .goOn:
            if let id = card.askId { TaskPeopleBook.shared.goOn(store, task: task, ask: id) }
        case .known:
            guard let id = card.askId else { return }
            Task {
                _ = await TaskPeopleBook.ask(store, ["type": "people.ask.act", "ask_id": id, "what": "known", "peer": card.peer])
                TaskPeopleBook.shared.forget(task)
            }
        case .review, .see, .swap, .answer:
            if let openMatter, let id = card.askId { openMatter(card.peer, id) } else if let openPerson { openPerson(card.peer) }
        }
    }
}

/// "1/4": how far the person got.
/// How far a matter is, one part for every page: green, `big` (50,
/// "2/4" inside) on top of a matter, small (20) on a row or a card.
struct ProgressRing: View {
    let done: Int
    let total: Int
    var big = false
    var body: some View {
        let side: CGFloat = big ? 50 : 20, w: CGFloat = big ? 5 : 3
        ZStack {
            Circle().stroke(Color.csRingTrack, lineWidth: w)
            Circle().trim(from: 0, to: total > 0 ? CGFloat(min(done, total)) / CGFloat(total) : 0)
                .stroke(Color.csGreen, style: StrokeStyle(lineWidth: w, lineCap: .round)).rotationEffect(.degrees(-90))
            if big {
                Text(verbatim: "\(done)/\(total)").font(.system(size: 13, weight: .semibold)).monospacedDigit().minimumScaleFactor(0.7)
            }
        }
        .frame(width: side, height: side)
        .help("\(done)/\(total)")
        .accessibilityElement().accessibilityLabel("\(done)/\(total)")
    }
}

// ================================================================ the message box

/// Over the box while @ is typed: the window's people to pick from; once picked, whom
/// it goes to and which matter it hangs on; held, why, and "Give to Claude".
struct AtBar: View {
    let at: PeopleAt.At
    let route: PeopleAt.Route?
    let people: PeopleState
    /// The matters with them, and which one it hangs on (nil: none).
    let matters: [TaskAsk]
    let hung: String?
    let pick: (PeopleAt.Name) -> Void
    let hang: (String?) -> Void
    let toClaude: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            if case .pick(let list) = at, !list.isEmpty {
                VStack(alignment: .leading, spacing: 0) {
                    Text(L("p.task.people.inWindow")).font(.system(size: 12)).foregroundStyle(Color.csSecondary).padding(.horizontal, 10).padding(.top, 8).padding(.bottom, 4)
                    ForEach(list, id: \.peer) { n in
                        let p = people.person(n.peer)
                        Button { pick(n) } label: {
                            HStack(spacing: 9) {
                                PeopleFace(path: p?.face, name: n.name, email: p?.email, size: 24)
                                Text(n.name).font(.system(size: 14))
                                Spacer(minLength: 0)
                            }
                            .padding(.horizontal, 10).padding(.vertical, 6).contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                    }
                }
                .padding(.bottom, 4)
                .background(RoundedRectangle(cornerRadius: 12, style: .continuous).fill(Color.csCard))
                .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).strokeBorder(Color.csLine, lineWidth: 1))
            }
            if case let .to(peer, name, _, _) = at, route.map({ if case .held = $0 { false } else { true } }) ?? true {
                let p = people.person(peer)
                HStack(spacing: 6) {
                    PeopleFace(path: p?.face, name: name, email: p?.email, size: 16)
                    Text(L("p.task.people.toThem %@", name)).font(.system(size: 12)).foregroundStyle(Color.csSecondary)
                }
                if !matters.isEmpty {
                    Menu {
                        ForEach(matters, id: \.askId) { m in Button(m.title) { hang(m.askId) } }
                        Button(L("p.task.people.hungNone")) { hang(nil) }
                    } label: {
                        Text(hung.flatMap { h in matters.first { $0.askId == h } }.map { L("p.task.people.hungOn %@", $0.title) } ?? L("p.task.people.hungNone"))
                            .font(.system(size: 12)).foregroundStyle(Color.csSecondary)
                    }
                    .menuStyle(.button).buttonStyle(.plain).fixedSize()
                }
            }
            if let route, let w = PeopleAt.heldWords(route) {
                HStack(spacing: 8) {
                    Text(w).font(.system(size: 12, weight: .semibold)).foregroundStyle(Color.csOrangeText).fixedSize(horizontal: false, vertical: true)
                    if case .held = route {
                        Button(L("p.task.people.toClaude"), action: toClaude).buttonStyle(PillStyle(kind: .soft, height: 26, font: 12, hPad: 10)).fixedSize()
                    }
                }
            }
        }
        .padding(.horizontal, 4)
    }
}
