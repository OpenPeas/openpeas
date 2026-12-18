import AppKit
import SwiftUI

// One matter opened (the phone's ask-detail): a white full page laid over the conversation (over the right column in two-column layout). From top to bottom:
// the top bar with the matter's name and project and the “···” system menu; the top block; the “Version N” line; the glance; Waiting on you; the “Done when” checklist (tick and circle as the checklist);
// three lines “Task on your computer”, “Full brief”, “Full history”; when it started and what it cost; the buttons or the writing box at the bottom.
// “Full brief” and “Full history” are the next level (`ask:{id}:full`, `ask:{id}:log`). All the words are in PeopleAskModel.swift.

/// Calls the core and reads its answer as `JSON`.
enum PeopleCall {
    @MainActor
    static func run(_ store: StateStore, _ a: [String: Any], timeout: Double = 30) async -> JSON {
        guard let body = try? JSONSerialization.data(withJSONObject: a),
              let r = try? await store.client.action(json: body, timeout: timeout),
              let data = try? JSONSerialization.data(withJSONObject: r),
              let j = try? JSONDecoder().decode(JSON.self, from: data) else { return .obj(["ok": .bool(false), "error": .str("offline")]) }
        return j
    }
}

/// One matter as its page has it: the card's at once, then the whole (`people.ask`) when it comes.
@MainActor
@Observable
final class AskLoad {
    var id = ""
    var matter: AskMatter?
    var gone = false
    private var loading = false

    func load(_ store: StateStore, _ id: String) async {
        if id != self.id { (self.id, matter, gone) = (id, nil, false) }
        // Screenshots and the layout sweep: the fake core answers no action (scripts/scenarios_people.py).
        let shot = store.people["_asks"][id]
        if !shot.isNull { matter = AskMatter(shot); return }
        guard !loading else { return }
        loading = true
        defer { loading = false }
        let r = await PeopleCall.run(store, ["type": "people.ask", "ask_id": id])
        guard self.id == id else { return }
        if r["ok"].bool == true { matter = AskMatter(r["ask"]) } else if r["error"].string == "gone" { gone = true }
    }
}

/// `ask:{id}`, `ask:{id}:full`, `ask:{id}:log` over a person's conversation.
struct PeopleAskPage: View {
    let store: StateStore
    let route: MainRoute
    let s: PeopleState
    let peer: String
    /// What follows 「ask:」.
    let sub: String
    @State private var load = AskLoad()

    var body: some View {
        let parts = sub.split(separator: ":").map(String.init)
        let id = parts.first ?? "", level = parts.count > 1 ? parts[1] : nil
        let book = AskBook(store.people)
        let card = book.matter(id)
        let m = load.matter.map { full in Self.fresh(full, card) } ?? card
        let t = AskText(now: Date().timeIntervalSince1970 * 1000, nameOf: { s.person($0)?.shown ?? "·" }, unreachable: { s.person($0)?.reach == "unreachable" })
        Group {
            if let m {
                switch level {
                case "full": AskFull(route: route, m: m, t: t, id: id)
                case "log": AskLog(route: route, m: m, t: t, id: id, store: store, s: s)
                case "window": AskWindowPage(store: store, route: route, m: m, name: t.nameOf(m.peer), id: id)
                default: AskDetail(store: store, route: route, s: s, m: m, t: t)
                }
            } else {
                VStack(spacing: 12) {
                    PageBar(title: "", onCard: true) { route.closePerson() }
                    Spacer()
                    if load.gone { Text(PT("ask.in.openFailed")).font(.system(size: 14)).foregroundStyle(Color.csSecondary) } else { ProgressView().controlSize(.small) }
                    Spacer()
                }
                .padding(14).cardBox(radius: 22)
            }
        }
        .task(id: "\(id)|\(card.map { "\($0.lastAt)|\($0.takeStep ?? "")|\($0.state ?? "")|\($0.told)" } ?? "")|\(s.person(peer)?.rev ?? 0)") { await load.load(store, id) }
        // Looked at: “Version N · edited by {name}” is not said again (the phone's seen_version).
        .onDisappear { if let m { AskSeen.mark(m.id, m.versions.last?.n ?? m.version) } }
    }

    /// The whole one, with what the state says is newer (a step the page has not fetched yet).
    static func fresh(_ full: AskMatter, _ card: AskMatter?) -> AskMatter {
        guard let card, card.lastAt > full.lastAt || card.take != full.take || card.told != full.told else { return full }
        var m = full
        (m.state, m.take, m.told, m.local, m.questions, m.deliver, m.review, m.lastAt) = (card.state, card.take, card.told, card.local, card.questions, card.deliver, card.review, card.lastAt)
        return m
    }
}

// MARK: - the page

struct AskDetail: View {
    let store: StateStore
    let route: MainRoute
    let s: PeopleState
    let m: AskMatter
    let t: AskText
    @State private var confirm: String?
    @State private var swapping = false
    @State private var revising = false
    @State private var reviseText = ""
    @State private var answering: String?
    @State private var answer = ""
    @State private var openItem: String?
    @State private var problem: String?
    /// A line's screenshots fetched, shown big.
    @State private var viewing: [URL] = []
    /// Where I picked to start it, one for the three parts of taking over (PeopleTake).
    @State private var pick = TakePick()

    private var name: String { t.nameOf(m.peer) }

    var body: some View {
        page
            // Accepted with “Accept and start”: its task's page once the computer opened it.
            .onChange(of: m.taskId) { _, id in
                if let id, !m.mine, TakeStart.arrived(store, ask: m.id, task: id) { openTask(id) }
            }
    }

    private var page: some View {
        VStack(spacing: 0) {
            PageBar(title: m.title.isEmpty ? PT("ask.someone") : m.title, small: small, onCard: true, back: { route.closePerson() }) { more }
                .padding(.horizontal, 10).padding(.top, 8)
            ScrollView {
                VStack(alignment: .leading, spacing: 12) {
                    // What waits for me first, where it stands after it.
                    questions
                    if ReviewView.checking(m, cloneUp: CloneState(store).awake) {
                        // My clone still checking: say so, no buttons till it is done.
                        AskBlock(top: .init(warm: false, title: PT("ask.review.checking", ["name": name]), body: [PT("ask.review.checkingNote")], spin: true))
                    } else if m.mine, let top = t.topOf(m) { AskBlock(top: top) }
                    if !m.mine { PeopleTake(store: store, m: m, t: t, tier: s.person(m.peer)?.tier ?? "me", part: .top, pick: pick) }
                    if let v = t.versionLine(m) { Text(v).font(.system(size: 13)).foregroundStyle(Color.csOrangeText).padding(.horizontal, 4) }
                    if showsGlance { glance }
                    AskFiles(store: store, peer: m.peer, of: ["ask_id": m.id], list: m.fields["attachments"])
                    if m.mine, m.state == "delivered" || (m.state == "working" && m.mark != nil) || m.final {
                        PeopleReview(store: store, m: m, t: t, part: .decisions)
                    }
                    if !m.mine { PeopleTake(store: store, m: m, t: t, tier: s.person(m.peer)?.tier ?? "me", part: .middle, pick: pick) }
                    checklist
                    rows
                    VStack(alignment: .leading, spacing: 4) {
                        if let x = t.sinceLine(m) { Text(x) }
                        if let c = AskText.costLine(m) { Text(c) }
                        if m.mine, m.final, m.state != "declined" { Text(PT("ask.review.doneNote", ["name": name])) }
                    }
                    .font(.system(size: 12)).foregroundStyle(Color.csFaint).multilineTextAlignment(.center)
                    .frame(maxWidth: .infinity)
                    if let problem { Text(problem).font(.system(size: 12)).foregroundStyle(Color.csRedText).padding(.horizontal, 4) }
                }
                .padding(.horizontal, 16).padding(.vertical, 12)
            }
            Rectangle().fill(Color.csLine).frame(height: 1)
            bottom.padding(.horizontal, 14).padding(.vertical, 12)
        }
        .cardBox(radius: 22)
        .sheet(isPresented: Binding(get: { !viewing.isEmpty }, set: { if !$0 { viewing = [] } })) {
            PictureViewer(pictures: viewing, at: 0, remove: { _ in }, close: { viewing = [] })
        }
        .accessibilityIdentifier("people.ask")
        // Another matter in the same page: what was picked for the last one does not carry over.
        .onChange(of: m.id) { pick.clear() }
    }

    /// A line's screenshots, fetched by this computer (people.ask.picture) and shown big; no spinner.
    private func look(_ item: String) {
        let n = AskText.pictures(m, item).count
        Task {
            var got: [URL] = []
            for i in 0..<n {
                let r = await PeopleCall.run(store, ["type": "people.ask.picture", "peer": m.peer, "ask_id": m.id, "item_id": item, "n": i], timeout: 120)
                if let p = r["path"].string { got.append(URL(fileURLWithPath: p)) }
            }
            if got.isEmpty { problem = PT("ask.in.openFailed") } else { viewing = got }
        }
    }

    private var small: String {
        if let p = AskText.short(m.project) { return p }
        return m.mine ? PT("ask.youTo", ["name": name]) : PT("ask.toYou", ["name": name])
    }

    /// “···”: a system menu.
    @ViewBuilder private var more: some View {
        Menu {
            if m.mine, !m.final, m.state != "delivered" {
                Button(PT("ask.changeAsk")) { withAnimation(Motion.move) { revising = true } }
                Button(PT("ask.cancelIt")) { confirm = "cancel" }
            }
            if !m.mine, m.state == "working" { Button(PT("ask.in.giveupBtn")) { confirm = "giveup" } }
            Button(PT("ask.in.seeProfile")) { route.peopleSub = "profile" }
            Button(PT("ask.copyAll")) { copyAll() }
        } label: {
            RoundIcon(symbol: "ellipsis")
        }
        .menuStyle(.borderlessButton).menuIndicator(.hidden).fixedSize()
        .help(PT("ask.moreActs")).accessibilityLabel(PT("ask.moreActs"))
    }

    private func copyAll() {
        let f = t.fullView(brief: m.fields, items: m.items, name: name, how: m.mine ? "sent" : "taken")
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(t.fullText(title: m.title, project: m.project, f), forType: .string)
    }

    /// Before the work starts, and while they look at what I asked: who, how long, by when; the one line; the care.
    private var showsGlance: Bool { m.beforeWork || m.state == "declined" || (m.mine && m.state == "working") }

    private var glance: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(t.headLine(estimate: m.fields["estimate"], due: m.fields["due_at"], name: name, how: m.mine ? "sent" : "taken"))
                .font(.system(size: 12)).foregroundStyle(Color.csSecondary)
            if let one = AskText.str(m.fields["one_line"]) ?? AskText.str(m.fields["want"]) {
                Text(one).font(.system(size: 15, weight: .semibold)).fixedSize(horizontal: false, vertical: true).textSelection(.enabled)
            }
            if let c = AskText.str(m.fields["careful"]) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(PT("ask.careful")).font(.system(size: 12, weight: .semibold)).foregroundStyle(Color.csOrangeText)
                    Text(c).font(.system(size: 13)).foregroundStyle(Color.csBody).fixedSize(horizontal: false, vertical: true)
                }
            }
        }
        .padding(14).frame(maxWidth: .infinity, alignment: .leading)
        .background(RoundedRectangle(cornerRadius: 16, style: .continuous).fill(Color.csInset))
    }

    // ---- Waiting on you (and what was decided)

    @ViewBuilder private var questions: some View {
        ForEach(t.questionGroups(m)) { g in
            VStack(alignment: .leading, spacing: 0) {
                HStack {
                    Text(g.title).font(.system(size: 14, weight: .semibold))
                    Spacer()
                    Text(g.count).font(.system(size: 12)).foregroundStyle(Color.csSecondary)
                }
                .padding(.bottom, 6)
                ForEach(g.rows) { q in
                    VStack(alignment: .leading, spacing: 4) {
                        Text(q.text).font(.system(size: 14)).fixedSize(horizontal: false, vertical: true).textSelection(.enabled)
                        HStack(spacing: 6) {
                            Text(q.sub).font(.system(size: 12, weight: q.warm ? .semibold : .regular)).foregroundStyle(q.warm ? Color.csOrangeText : Color.csSecondary)
                            if let tag = q.tag { Text(tag).font(.system(size: 11)).foregroundStyle(Color.csFaint) }
                        }
                        if g.waiting { answerBox(q.id) }
                    }
                    .padding(.vertical, 8)
                    .contentShape(Rectangle())
                    .onTapGesture { if g.waiting { withAnimation(Motion.move) { answering = q.id } } }
                    if q.id != g.rows.last?.id { Rectangle().fill(Color.csLine).frame(height: 1) }
                }
            }
            .padding(14).cardBox(radius: 16)
        }
    }

    @ViewBuilder private func answerBox(_ id: String) -> some View {
        if answering == id {
            VStack(alignment: .trailing, spacing: 8) {
                TextField(PT("ask.sayThis", ["name": name]), text: $answer, axis: .vertical).lineLimit(1...6).modifier(ShortField())
                Text(PT("ask.yourCall")).font(.system(size: 12)).foregroundStyle(Color.csFaint).frame(maxWidth: .infinity, alignment: .leading)
                HStack(spacing: 8) {
                    // “Have my clone check the project” (ask-detail 2.5): it answers them itself when it finds it.
                    Button(PT("ask.lookIt")) {
                        Task {
                            let r = await PeopleCall.run(store, ["type": "people.ask.run", "what": "look", "ask_id": m.id, "question_id": id, "peer": m.peer], timeout: 40)
                            if r["ok"].bool == true { answering = nil } else { problem = PT("ask.in.runFailed") }
                        }
                    }
                    .buttonStyle(PillStyle(kind: .white, height: 32, font: 13))
                    Spacer()
                    Button(PT("ask.think")) { withAnimation(Motion.move) { answering = nil } }.buttonStyle(PillStyle(kind: .white, height: 32, font: 13))
                    Button(PT("ask.in.send")) { send(["what": "answer", "question_id": id, "text": answer]) { answering = nil; answer = "" } }
                        .buttonStyle(PillStyle(kind: answer.trimmingCharacters(in: .whitespaces).isEmpty ? .disabled : .soft, height: 32, font: 13))
                        .disabled(answer.trimmingCharacters(in: .whitespaces).isEmpty)
                }
            }
            .padding(.top, 6)
        }
    }

    // ---- “Done when”

    private var checklist: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack {
                Text(PT("ask.howDone")).font(.system(size: 14, weight: .semibold))
                Spacer()
                Text(t.itemsHead(m)).font(.system(size: 12)).foregroundStyle(Color.csSecondary)
            }
            .padding(.bottom, 4)
            ForEach(t.itemRows(m)) { r in
                VStack(alignment: .leading, spacing: 6) {
                    HStack(alignment: .firstTextBaseline, spacing: 10) {
                        AskMark(mark: r.mark, n: r.n)
                        VStack(alignment: .leading, spacing: 3) {
                            Text(r.nice ? PT("ask.nicePar", ["x": r.text]) : r.text).font(.system(size: 14)).foregroundStyle(r.mark == "moved" ? Color.csFaint : Color.csText)
                                .fixedSize(horizontal: false, vertical: true).textSelection(.enabled)
                            if let note = r.note {
                                Text(note).font(.system(size: 12, weight: r.warm ? .medium : .regular)).foregroundStyle(r.warm ? Color.csOrangeText : Color.csSecondary)
                                    .fixedSize(horizontal: false, vertical: true)
                            }
                        }
                        Spacer(minLength: 4)
                        // Level with the line's words, not floating above them.
                        if !r.pictures.isEmpty { AskShots(pictures: r.pictures) { look(r.id) }.alignmentGuide(.firstTextBaseline) { $0.height * 0.62 } }
                        if canOpen(r) { RowChevron(open: openItem == r.id) }
                    }
                    if openItem == r.id { delivered(r) }
                }
                .padding(.vertical, 8)
                .contentShape(Rectangle())
                .onTapGesture { if canOpen(r) { withAnimation(Motion.move) { openItem = openItem == r.id ? nil : r.id } } }
            }
        }
        .padding(14).cardBox(radius: 16)
    }

    /// Once delivered a line opens: where it is, how they checked, what my clone found (ask-review 2.4, in place).
    private func canOpen(_ r: AskText.ItemRow) -> Bool {
        ["done", "ask", "no"].contains(r.mark) && ["delivered", "accepted", "accepted_partial"].contains(m.state ?? "")
    }

    private func delivered(_ r: AskText.ItemRow) -> some View {
        let d = m.deliver["body"]["items"].array.first { $0["item_id"].string == r.id } ?? .null
        let c = m.check["items"].array.first { $0["item_id"].string == r.id }
        return VStack(alignment: .leading, spacing: 6) {
            Text(PT("ask.review.theyWrote", ["name": name])).font(.system(size: 11)).foregroundStyle(Color.csFaint)
            line(PT("ask.review.where"), AskText.str(d["where"]) ?? PT("ask.review.notSaid"))
            line(PT("ask.review.how"), AskText.saidHow(d["how_verified"]) ?? PT("ask.in.unknownHow"))
            if let c {
                let ok = c["verdict"].string == "ok"
                Text(ok ? PT("ask.review.cloneOk") : c["verdict"].string == "missing" ? PT("ask.review.missingTitle") : PT("ask.review.doubtTitle"))
                    .font(.system(size: 13, weight: .semibold)).foregroundStyle(ok ? Color.csOkFg : Color.csOrangeText)
                if let n = AskText.str(c["note"]) { Text(n).font(.system(size: 12)).foregroundStyle(Color.csBody).fixedSize(horizontal: false, vertical: true) }
                if !ok, m.state == "delivered" {
                    Text(PT(c["verdict"].string == "missing" ? "ask.review.hintMissing" : "ask.review.hintDoubt", ["name": name]))
                        .font(.system(size: 12)).foregroundStyle(Color.csFaint)
                }
            }
        }
        .padding(12).frame(maxWidth: .infinity, alignment: .leading)
        .background(RoundedRectangle(cornerRadius: 12, style: .continuous).fill(Color.csInset))
    }

    private func line(_ a: String, _ b: String) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 10) {
            Text(a).font(.system(size: 12)).foregroundStyle(Color.csSecondary).frame(width: 64, alignment: .leading)
            Text(b).font(.system(size: 13)).fixedSize(horizontal: false, vertical: true).textSelection(.enabled)
        }
    }

    // ---- the three rows

    private var rows: some View {
        VStack(spacing: 0) {
            if let task = m.taskId, !m.mine || m.final {
                AskLinkRow(title: PT("ask.in.taskRow"), value: AskText.short(m.project) ?? L("p.mac.openTask")) { openTask(task) }
                Rectangle().fill(Color.csLine).frame(height: 1)
            }
            // No “Version 1” while there is only one.
            AskLinkRow(title: PT("ask.full"), value: m.version > 1 ? PT("ask.ver", ["n": m.version]) : nil) { route.peopleSub = "ask:\(m.id):full" }
            Rectangle().fill(Color.csLine).frame(height: 1)
            AskLinkRow(title: PT("ask.log"), value: AskText.cloneTalk(m) > 0 ? PT("ask.talked", ["n": AskText.cloneTalk(m)]) : "") { route.peopleSub = "ask:\(m.id):log" }
            // The window the matter became, both people see it.
            if AskWindowPage.shows(m) {
                Rectangle().fill(Color.csLine).frame(height: 1)
                let n = m.window["count"].int ?? 0
                AskLinkRow(title: L(m.mine ? "askwin.rowTheirs %@" : "askwin.rowMine %@", name), value: n > 0 ? L("askwin.count %lld", n) : L("askwin.quiet")) {
                    route.peopleSub = "ask:\(m.id):window"
                }
            }
        }
        .padding(.horizontal, 14).cardBox(radius: 16)
    }

    /// “Open this task”: its terminal when it has one, else the task's page.
    private func openTask(_ id: String) {
        if Terminals.shared.has(id) { TerminalDock.shared.open(id) } else { route.go("task", task: id) }
    }

    // ---- the bottom

    @ViewBuilder private var bottom: some View {
        if let c = confirm {
            confirmCard(c)
        } else if revising {
            reviseCard
        } else if swapping {
            PeopleSwapCard(store: store, route: route, s: s, m: m, t: t) { swapping = false }
        } else if !m.mine {
            PeopleTake(store: store, m: m, t: t, tier: s.person(m.peer)?.tier ?? "me", part: .bottom, pick: pick, takeMode: s.person(m.peer)?.takeMode)
        } else if (m.state == "declined" || m.state == "given_up") && !m.known {
            VStack(spacing: 8) {
                Button(PT("ask.swap")) { withAnimation(Motion.move) { swapping = true } }.buttonStyle(PillStyle(kind: .primary, height: 40, font: 15)).frame(maxWidth: .infinity)
                Button(PT("ask.gotIt")) { send(["what": "known"]) { route.closePerson() } }.buttonStyle(PillStyle(kind: .white, height: 40, font: 15))
            }
        } else if ReviewView.checking(m, cloneUp: CloneState(store).awake) {
            EmptyView()
        } else if m.state == "delivered" || m.state == "accepted" || m.state == "accepted_partial" {
            PeopleReview(store: store, m: m, t: t, part: .bottom)
        } else if !m.final {
            AskComposer(store: store, peer: m.peer, askId: m.id, name: name)
        }
    }

    /// Cancel, Stop: the same kind of card as settings' “Your clone” confirm (not a system alert).
    private func confirmCard(_ what: String) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(what == "cancel" ? PT("ask.cancelTitle", ["title": m.title]) : PT("ask.in.giveupAsk", ["name": name])).font(.system(size: 15, weight: .semibold))
            Text(what == "cancel" ? PT("ask.cancelBody", ["name": name]) : PT("ask.in.giveupBody")).font(.system(size: 13)).foregroundStyle(Color.csSecondary)
                .fixedSize(horizontal: false, vertical: true)
            HStack(spacing: 8) {
                Spacer()
                Button(PT("ask.think")) { confirm = nil }.buttonStyle(PillStyle(kind: .white, height: 34, font: 14))
                Button(what == "cancel" ? PT("ask.cancelIt") : PT("ask.in.giveupQuiet")) {
                    send(["what": what]) { confirm = nil }
                }
                .buttonStyle(PillStyle(kind: .danger, height: 34, font: 14))
            }
        }
    }

    /// Change the request: one sentence, my clone changes it, I look before it goes.
    private var reviseCard: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(PT("ask.changeAsk")).font(.system(size: 15, weight: .semibold))
            TextField(PT("ask.editWhat"), text: $reviseText, axis: .vertical).lineLimit(2...6).modifier(ShortField())
            Text(PT("ask.changeHow1", ["n": m.version + 1]) + PT("ask.changeHow2", ["name": name])).font(.system(size: 12)).foregroundStyle(Color.csSecondary)
                .fixedSize(horizontal: false, vertical: true)
            HStack(spacing: 8) {
                Spacer()
                Button(PT("ask.noChange")) { withAnimation(Motion.move) { revising = false } }.buttonStyle(PillStyle(kind: .white, height: 34, font: 14))
                Button(PT("ask.letChange")) { revise() }
                    .buttonStyle(PillStyle(kind: reviseText.trimmingCharacters(in: .whitespaces).isEmpty ? .disabled : .primary, height: 34, font: 14))
                    .disabled(reviseText.trimmingCharacters(in: .whitespaces).isEmpty)
            }
        }
    }

    private func revise() {
        var brief = m.fields.any as? [String: Any] ?? [:]
        brief["items"] = m.items.map { ["item_id": $0.id, "text": $0.text, "level": $0.nice ? "nice" : "must"] }
        let a: [String: Any] = ["type": "people.ask.run", "what": "draft", "step": "revise", "draft_id": "dr_" + UUID().uuidString.lowercased().replacingOccurrences(of: "-", with: ""),
                                "turn": 1, "to": m.peer, "said": reviseText, "brief": brief, "ask_id": m.id, "revise_of": ["ask_id": m.id, "version": m.version]]
        store.act(a)
        withAnimation(Motion.move) { (revising, reviseText) = (false, "") }
    }

    private func send(_ a: [String: Any], then: @escaping () -> Void = {}) {
        Task {
            var x = a
            (x["type"], x["ask_id"], x["peer"]) = ("people.ask.act", m.id, m.peer)
            let r = await PeopleCall.run(store, x)
            if r["ok"].bool == true { problem = nil; then() } else { problem = r["error"].string == "gone" ? PT("ask.notSentNow") : PT("ask.notSaved") }
        }
    }
}

// MARK: - parts

/// The block at the top: light orange with a thin orange edge when it waits for me, grey when not.
/// The same block on every matter page (sent, taken, review): the ring on the left while there is work, the
/// title and its lines on the right; light red for what looks like a password.
struct AskBlock: View {
    let top: AskText.Top
    var body: some View {
        HStack(alignment: .center, spacing: 14) {
            if let r = top.ring { ProgressRing(done: r.done, total: r.total, big: true) }
            VStack(alignment: .leading, spacing: 5) {
                HStack(spacing: 8) {
                    if top.spin { ProgressView().controlSize(.small) }
                    Text(top.title).font(.system(size: 15, weight: .semibold))
                        .foregroundStyle(top.red ? Color.csRedText : top.warm ? Color.csOrangeText : Color.csText)
                        .fixedSize(horizontal: false, vertical: true)
                }
                ForEach(Array(top.body.enumerated()), id: \.offset) { _, x in
                    Text(x).font(.system(size: 13)).foregroundStyle(Color.csBody).fixedSize(horizontal: false, vertical: true).textSelection(.enabled)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .padding(14).frame(maxWidth: .infinity, alignment: .leading)
        .background(RoundedRectangle(cornerRadius: 16, style: .continuous).fill(top.red ? Color.csSecretBg : top.warm ? Color.csMild : Color.csInset))
        .overlay(RoundedRectangle(cornerRadius: 16, style: .continuous).strokeBorder(top.red ? Color.csRedText.opacity(0.4) : top.warm ? Color.csOrange.opacity(0.45) : .clear, lineWidth: 1))
    }
}

/// A line's mark (checklist.md): a grey number before the work, an empty ring, a green tick, an orange question
/// mark, an arrow for what moved into the spin-off.
struct AskMark: View {
    let mark: String
    let n: Int
    var body: some View {
        Group {
            switch mark {
            case "num": Text("\(n)").font(.system(size: 12, weight: .semibold)).foregroundStyle(Color.csFaint)
            case "done": Image(systemName: "checkmark.circle.fill").foregroundStyle(Color.csGreen)
            case "ask": Image(systemName: "questionmark.circle.fill").foregroundStyle(Color.csOrange)
            case "moved": Image(systemName: "arrow.right.circle").foregroundStyle(Color.csFaint)
            default: Image(systemName: "circle").foregroundStyle(Color.csDotGray)
            }
        }
        .font(.system(size: 16)).frame(width: 20)
        .accessibilityLabel(mark == "done" ? PT("ask.aDone") : mark == "num" ? "\(n)" : PT("ask.aTodo"))
    }
}

struct AskLinkRow: View {
    let title: String
    let value: String?
    let act: () -> Void
    var body: some View {
        Button(action: act) {
            HStack(spacing: 8) {
                Text(title).font(.system(size: 14))
                Spacer(minLength: 8)
                if let value { Text(value).font(.system(size: 13)).foregroundStyle(Color.csSecondary).lineLimit(1) }
                RowChevron()
            }
            .frame(minHeight: 42).contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }
}

/// “Tell {name} about this…”: one line, growing; what is said hangs on the matter and shows in the chat too.
struct AskComposer: View {
    let store: StateStore
    let peer: String
    let askId: String
    let name: String
    @State private var text = ""
    @FocusState private var writing: Bool
    var body: some View {
        HStack(alignment: .bottom, spacing: 6) {
            WriteArea(text: $text, label: PT("ask.in.composer", ["name": name]), hint: PT("ask.in.composer", ["name": name]), focused: $writing,
                      send: send, id: "people.ask.write", low: true)
            Button(action: send) {
                Image(systemName: "arrow.up").font(.system(size: 14, weight: .bold)).foregroundStyle(.white)
                    .frame(width: 32, height: 32).background(Circle().fill(empty ? Color.csDotGray : Color.csOrange))
            }
            .buttonStyle(.plain).disabled(empty).help(PT("ask.in.send")).accessibilityLabel(PT("ask.in.send"))
        }
        .modifier(WriteBoxLook())
    }
    private var empty: Bool { text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
    private func send() {
        guard !empty else { return }
        store.act(["type": "people.say", "peer": peer, "text": text, "ask_id": askId, "client_id": UUID().uuidString])
        text = ""
    }
}

/// “Ask someone else”: everyone else (not the one who did not take it, nor one it came from), then a look before it goes
///.
struct PeopleSwapCard: View {
    let store: StateStore
    let route: MainRoute
    let s: PeopleState
    let m: AskMatter
    let t: AskText
    let close: () -> Void
    @State private var to: Person?
    @State private var sending = false
    @State private var failed = false

    var body: some View {
        let old = t.nameOf(m.peer)
        let others = People.sorted(s.contacts).filter { $0.id != m.peer && $0.id != m.swappedFrom["peer"].string && !$0.gone && $0.canAsk != false }
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                Text(to.map { PT("ask.swapLook", ["name": $0.shown]) } ?? PT("ask.swap")).font(.system(size: 15, weight: .semibold))
                Spacer()
                Button { close() } label: { Image(systemName: "xmark").font(.system(size: 12, weight: .semibold)).foregroundStyle(Color.csSecondary) }
                    .buttonStyle(.plain).help(PT("ask.think"))
            }
            if let to {
                Text(PT(m.version > 1 ? "ask.swapSameLast" : "ask.swapSame", ["name": old])).font(.system(size: 13)).foregroundStyle(Color.csSecondary)
                Text(t.headLine(estimate: m.fields["estimate"], due: m.fields["due_at"], name: to.shown, how: "draft")).font(.system(size: 12)).foregroundStyle(Color.csSecondary)
                if failed { Text(PT("ask.notSaved")).font(.system(size: 12)).foregroundStyle(Color.csRedText) }
                HStack(spacing: 8) {
                    Button(PT("ask.think")) { self.to = nil }.buttonStyle(PillStyle(kind: .white, height: 36, font: 14))
                    Button(PT("ask.sendTo", ["name": to.shown])) { send(to, old: old) }.buttonStyle(PillStyle(kind: .primary, height: 36, font: 14)).disabled(sending)
                }
            } else if others.isEmpty {
                Text(PT("ask.noOthers")).font(.system(size: 13)).foregroundStyle(Color.csSecondary)
                Button(PT("ask.addContact")) { route.peer = nil; route.peopleAdding = true }.buttonStyle(PillStyle(kind: .primary, height: 36, font: 14))
            } else {
                ScrollView {
                    VStack(spacing: 0) {
                        ForEach(others) { p in
                            Button { to = p } label: {
                                HStack(spacing: 10) {
                                    PeopleFace(path: p.face, name: p.shown, email: p.email, size: 28)
                                    Text(p.shown).font(.system(size: 14))
                                    Spacer()
                                }
                                .frame(minHeight: 38).contentShape(Rectangle())
                            }
                            .buttonStyle(.plain)
                        }
                    }
                }
                .frame(maxHeight: 180)
                Text(PT("ask.swapNote1")).font(.system(size: 12)).foregroundStyle(Color.csFaint)
                Text(PT(m.state == "given_up" ? "ask.swapNoteStop" : "ask.swapNote2", ["name": old])).font(.system(size: 12)).foregroundStyle(Color.csFaint)
            }
        }
    }

    private func send(_ p: Person, old: String) {
        sending = true
        Task {
            let olds = [old, s.person(m.peer)?.name, s.person(m.peer)?.remark].compactMap { $0 }
            let r = await PeopleCall.run(store, ["type": "people.ask.swap", "peer": m.peer, "ask_id": m.id, "to": p.id, "old_names": olds, "new_name": p.shown])
            sending = false
            if r["ok"].bool == true, let id = r["ask_id"].string { route.openPerson(p.id, sub: "ask:\(id)") } else { failed = true }
        }
    }
}

// MARK: - full handoff text、all exchanges

struct AskFull: View {
    let route: MainRoute
    let m: AskMatter
    let t: AskText
    let id: String
    @State private var copied = false
    var body: some View {
        let name = t.nameOf(m.peer)
        let v = m.versions.last, prev = m.versions.count > 1 ? m.versions[m.versions.count - 2] : nil
        let said = v?.sourceMsg.flatMap { sm in m.events.first { $0.id == sm }?.body["text"].string }
        let f = t.fullView(brief: m.fields, items: m.items, name: name, how: m.mine ? "sent" : "taken", v: v, prev: prev, said: said, byMe: v.map { $0.speaker != m.peer } ?? false)
        VStack(spacing: 0) {
            PageBar(title: PT("ask.full"), small: m.title, onCard: true, back: { route.peopleSub = "ask:\(id)" }) {
                Button(copied ? PT("ask.copied") : PT("ask.copyAll")) {
                    NSPasteboard.general.clearContents()
                    NSPasteboard.general.setString(t.fullText(title: m.title, project: m.project, f), forType: .string)
                    copied = true
                }
                .buttonStyle(PillStyle(kind: .white, height: 30, font: 13)).fixedSize()
            }
            .padding(.horizontal, 10).padding(.top, 8)
            ScrollView {
                VStack(alignment: .leading, spacing: 14) {
                    if let b = f.banner {
                        VStack(alignment: .leading, spacing: 3) {
                            Text(b).font(.system(size: 13, weight: .semibold)).foregroundStyle(Color.csOrangeText)
                            if let by = f.by { Text(by).font(.system(size: 12)).foregroundStyle(Color.csBody) }
                            if let s = f.said { Text(s).font(.system(size: 12)).foregroundStyle(Color.csSecondary) }
                        }
                        .padding(12).frame(maxWidth: .infinity, alignment: .leading)
                        .background(RoundedRectangle(cornerRadius: 12, style: .continuous).fill(Color.csMild))
                    }
                    ForEach(f.sections) { s in
                        VStack(alignment: .leading, spacing: 5) {
                            Text(s.title).font(.system(size: 13, weight: .semibold)).foregroundStyle(Color.csSecondary)
                            ForEach(Array(s.lines.enumerated()), id: \.offset) { _, l in
                                VStack(alignment: .leading, spacing: 2) {
                                    if !l.text.isEmpty {
                                        Text((s.list == "num" ? "\(l.n ?? 0). " : s.list == "dot" ? "· " : "") + (l.nice ? PT("ask.nicePar", ["x": l.text]) : l.text))
                                            .font(.system(size: 14)).fixedSize(horizontal: false, vertical: true).textSelection(.enabled)
                                    }
                                    if let n = l.note { Text(n).font(.system(size: 12)).foregroundStyle(Color.csOrangeText) }
                                }
                            }
                        }
                    }
                }
                .padding(.horizontal, 18).padding(.vertical, 12)
            }
        }
        .cardBox(radius: 22)
    }
}

struct AskLog: View {
    let route: MainRoute
    let m: AskMatter
    let t: AskText
    let id: String
    let store: StateStore
    let s: PeopleState
    var body: some View {
        let name = t.nameOf(m.peer), p = s.person(m.peer)
        VStack(spacing: 0) {
            PageBar(title: PT("ask.log"), small: m.title, onCard: true, back: { route.peopleSub = "ask:\(id)" }).padding(.horizontal, 10).padding(.top, 8)
            ScrollView {
                VStack(alignment: .leading, spacing: 12) {
                    Text(PT("ask.logNote")).font(.system(size: 12)).foregroundStyle(Color.csFaint)
                    ForEach(Array(t.byDays(t.logRows(m)).enumerated()), id: \.offset) { _, day in
                        Text(day.title).font(.system(size: 12, weight: .semibold)).foregroundStyle(Color.csSecondary).frame(maxWidth: .infinity)
                        ForEach(day.rows) { r in
                            HStack(alignment: .top, spacing: 10) {
                                switch r.face {
                                case "me": PeopleFace(path: nil, image: CloneFace.shared.image, name: CloneState(store).owner, email: PeopleState(store.people).myEmail, size: 24)
                                case "peer": PeopleFace(path: p?.face, name: name, email: p?.email, size: 24)
                                default:
                                    Image(systemName: r.kind == "clone" ? "sparkles" : "circle.fill").font(.system(size: r.kind == "clone" ? 12 : 6))
                                        .foregroundStyle(Color.csFaint).frame(width: 24, height: 20)
                                }
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(r.who + " · " + AskDay.clock(r.at)).font(.system(size: 12)).foregroundStyle(Color.csFaint).lineLimit(1).fixedSize()
                                    Text(r.text).font(.system(size: 14)).fixedSize(horizontal: false, vertical: true).textSelection(.enabled)
                                    if let sub = r.sub {
                                        Text(sub).font(.system(size: 12)).foregroundStyle(r.warmSub ? Color.csOrangeText : Color.csSecondary).fixedSize(horizontal: false, vertical: true)
                                    }
                                    if let tag = r.tag { Text(tag).font(.system(size: 11)).foregroundStyle(Color.csFaint) }
                                }
                                Spacer(minLength: 0)
                            }
                        }
                    }
                }
                .padding(.horizontal, 18).padding(.vertical, 12)
            }
        }
        .cardBox(radius: 22)
    }
}

// MARK: - matters not done, over a conversation

/// The matters with this person not done (the phone's contact chat).
/// 2.2): only the one that matters most shows, then one line “N more” (“M waiting on you” when some wait
/// for me) that opens the rest in place, “Hide” at the bottom. Those waiting for me light orange with a thin
/// orange edge and a solid button, the others grey with an arrow.
struct PeopleAskBox: View {
    let store: StateStore
    let route: MainRoute
    let p: Person
    @State private var all = false

    var body: some View {
        let s = PeopleState(store.people)
        let t = AskText(now: Date().timeIntervalSince1970 * 1000, nameOf: { s.person($0)?.shown ?? "·" }, unreachable: { s.person($0)?.reach == "unreachable" })
        let rows = t.rows(AskBook(store.people), peer: p.id, tier: p.tier)
        if !rows.isEmpty {
            // Only one solid orange in the window: the first that waits for me has it.
            let first = rows.first { $0.urgent }?.id
            let rest = rows.dropFirst()
            let waiting = rest.filter(\.urgent).count
            VStack(spacing: 6) {
                ForEach(all ? rows : [rows[0]]) { r in row(r, solid: r.id == first) }
                if !rest.isEmpty {
                    Button(all ? L("mini.collapse") : waiting > 0 ? PT("contactChat.moreAsksWait", ["n": rest.count, "w": waiting]) : PT("contactChat.moreAsks", ["n": rest.count])) {
                        withAnimation(Motion.move) { all.toggle() }
                    }
                    .buttonStyle(.plain).font(.system(size: 12, weight: waiting > 0 && !all ? .semibold : .regular))
                    .foregroundStyle(waiting > 0 && !all ? Color.csOrangeText : Color.csSecondary)
                    .accessibilityIdentifier("people.asks.more")
                }
            }
            .padding(.horizontal, 14).padding(.vertical, 8)
            .accessibilityIdentifier("people.asks")
        }
    }

    private func row(_ r: AskRow, solid: Bool) -> some View {
        Button { open(r) } label: {
            HStack(spacing: 10) {
                if let g = r.progress, g.total > 0 {
                    ProgressRing(done: g.done, total: g.total)
                } else if r.spinning {
                    ProgressView().controlSize(.small).frame(width: 22)
                }
                VStack(alignment: .leading, spacing: 1) {
                    if !r.line1.isEmpty { Text(r.line1).font(.system(size: 11)).foregroundStyle(Color.csSecondary).lineLimit(1) }
                    Text(r.title).font(.system(size: 13, weight: .semibold)).lineLimit(1)
                    Text(r.line3).font(.system(size: 12, weight: r.urgent ? .semibold : .regular)).foregroundStyle(r.urgent ? Color.csOrangeText : Color.csSecondary).lineLimit(1)
                }
                Spacer(minLength: 6)
                if r.urgent, let b = r.button {
                    Text(b).font(.system(size: 13, weight: .semibold)).foregroundStyle(solid ? .white : Color.csSoftText)
                        .padding(.horizontal, 12).frame(height: 30)
                        .background(RoundedRectangle(cornerRadius: Corner.button, style: .continuous).fill(solid ? Color.csOrange : Color.csSoft))
                } else {
                    RowChevron()
                }
            }
            .padding(.horizontal, 12).padding(.vertical, 8)
            .background(RoundedRectangle(cornerRadius: 14, style: .continuous).fill(r.urgent ? Color.csMild : Color.csInset))
            .overlay(RoundedRectangle(cornerRadius: 14, style: .continuous).strokeBorder(r.urgent ? Color.csOrange.opacity(0.45) : .clear, lineWidth: 1))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }

    private func open(_ r: AskRow) {
        route.peopleSub = r.opens ?? (r.draft ? "give:\(r.id)" : "ask:\(r.id)")
    }
}

/// The small picture on a line that has screenshots: the first one's small copy, “+N” in
/// its corner for more; a picture mark when there is no small copy. Clicked: shown big.
struct AskShots: View {
    let pictures: [String?]
    let open: () -> Void
    var body: some View {
        Button(action: open) {
            Group {
                if let t = pictures.first ?? nil, let d = Data(base64Encoded: t), let img = NSImage(data: d) {
                    Image(nsImage: img).resizable().scaledToFill()
                } else {
                    Image(systemName: "photo").font(.system(size: 16)).foregroundStyle(Color.csSecondary)
                        .frame(maxWidth: .infinity, maxHeight: .infinity).background(Color.csInset)
                }
            }
            .frame(width: 40, height: 40).clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
            .overlay(alignment: .bottomTrailing) {
                if pictures.count > 1 {
                    Text(verbatim: "+\(pictures.count - 1)").font(.system(size: 10, weight: .bold)).foregroundStyle(.white)
                        .padding(.horizontal, 4).padding(.vertical, 1).background(Capsule().fill(Color.black.opacity(0.6))).padding(2)
                }
            }
        }
        .buttonStyle(.plain).help(PT("ask.review.shot")).accessibilityLabel(PT("ask.review.shot"))
        .accessibilityIdentifier("people.ask.shots")
    }
}

// MARK: - the window the matter became

/// One line of the matter's task window (protocol-people 4.8 `ask.log`), as both people see it.
struct AskWinLine: Equatable, Identifiable {
    var n: Int
    var v: Int
    var at: String
    var who: String
    var j: JSON
    var id: Int { n }
    init?(_ j: JSON) {
        guard let n = j["n"].int, let who = j["who"].string else { return nil }
        (self.n, self.v, self.at, self.who, self.j) = (n, j["v"].int ?? 1, j["at"].string ?? "", who, j)
    }
    var text: String { j["text"].string ?? "" }
    var masked: Int { j["masked"].int ?? 0 }
    var cut: Bool { j["cut"].bool == true }
    var error: Bool { j["error"].bool == true }
    /// A step that folds into a line between two sentences (a command, a file read, …).
    var isStep: Bool { who == "cmd" || who == "step" }
    var date: Date? { ISO.date(at) }
    var step: Timeline.Step? {
        if who == "cmd" { return Timeline.Step(kind: .run, at: date, command: j["command"].string, error: error) }
        guard who == "step", let k = Timeline.Kind(rawValue: j["kind"].string ?? "") else { return nil }
        return Timeline.Step(kind: k, at: date, file: j["file"].string, what: j["what"].string, error: error)
    }
}

/// `ask:{id}:window`: the task window of a matter, in time order, read only; asked for again every 3 s while open
/// (`people.ask.window`). The lines and words: the phone's ask-detail (I entrusted it) and ask-incoming (I took it).
struct AskWindowPage: View {
    let store: StateStore
    let route: MainRoute
    let m: AskMatter
    let name: String
    let id: String
    @State private var lines: [Int: AskWinLine] = [:]
    @State private var rev = 0
    @State private var last = 0
    @State private var have = 0
    @State private var takes = true
    @State private var loaded = false
    @State private var open: Set<String> = []

    /// The row is there once the other side took it on (something came, or it is at work).
    static func shows(_ m: AskMatter) -> Bool {
        guard !m.web else { return false }
        if !m.window.isNull { return true }
        return ["working", "delivered"].contains(m.state ?? "") || (!m.mine && m.taskId != nil && !m.beforeWork)
    }

    var body: some View {
        VStack(spacing: 0) {
            PageBar(title: L(m.mine ? "askwin.titleTheirs %@" : "askwin.rowMine %@", name), small: m.title, onCard: true, back: { route.peopleSub = "ask:\(id)" })
                .padding(.horizontal, 10).padding(.top, 8)
            ScrollViewReader { sv in
                ScrollView {
                    VStack(alignment: .leading, spacing: 12) {
                        Text(note).font(.system(size: 12)).foregroundStyle(Color.csFaint).fixedSize(horizontal: false, vertical: true)
                        if loaded && lines.isEmpty {
                            Text(m.mine ? L("askwin.emptyTheirs %@", name) : L("askwin.emptyMine %@", name))
                                .font(.system(size: 13)).foregroundStyle(Color.csSecondary).fixedSize(horizontal: false, vertical: true)
                                .frame(maxWidth: .infinity).padding(.vertical, 24)
                        }
                        ForEach(Array(groups.enumerated()), id: \.offset) { _, g in group(g) }
                        if have < last { foot(L("askwin.missing %@", name)) }
                        if m.final { foot(L(m.mine ? "askwin.endedTheirs %@" : "askwin.endedMine %@", name)) }
                        Color.clear.frame(height: 1).id("end")
                    }
                    .padding(.horizontal, 18).padding(.vertical, 12)
                }
                .onChange(of: lines.count) { withAnimation(Motion.move) { sv.scrollTo("end", anchor: .bottom) } }
            }
        }
        .cardBox(radius: 22)
        .accessibilityIdentifier("people.ask.window")
        // Leaving the page cancels the task, and with it the asking.
        .task(id: id) {
            while !Task.isCancelled {
                await fetch()
                try? await Task.sleep(nanoseconds: 3_000_000_000)
            }
        }
    }

    private var note: String {
        if m.mine { return L("askwin.noteTheirs %@", name) }
        return takes ? L("askwin.noteMine %@", name) : L("askwin.old %@", name)
    }

    private func fetch() async {
        let r = await PeopleCall.run(store, ["type": "people.ask.window", "ask_id": id, "since": rev])
        guard r["ok"].bool == true else { return }
        var got = lines
        for e in r["entries"].array.compactMap(AskWinLine.init) where (got[e.n]?.v ?? 0) <= e.v { got[e.n] = e }
        lines = got
        rev = r["rev"].int ?? rev
        last = r["last"].int ?? last
        have = r["have"].int ?? have
        takes = r["takes"].bool ?? takes
        loaded = true
    }

    // ---- what is shown: sentences one by one, the steps between two of them in one line

    private enum Group { case line(AskWinLine), steps([AskWinLine]) }

    private var groups: [Group] {
        let sorted = lines.values.sorted { ($0.at, $0.n) < ($1.at, $1.n) }
        var out: [Group] = []
        var run: [AskWinLine] = []
        for l in sorted {
            if l.isStep { run.append(l); continue }
            if !run.isEmpty { out.append(.steps(run)); run = [] }
            out.append(.line(l))
        }
        if !run.isEmpty { out.append(.steps(run)) }
        return out
    }

    @ViewBuilder private func group(_ g: Group) -> some View {
        switch g {
        case .line(let l): line(l)
        case .steps(let ls): steps(ls)
        }
    }

    @ViewBuilder private func line(_ l: AskWinLine) -> some View {
        switch l.who {
        case "you":
            VStack(alignment: .trailing, spacing: 3) {
                Text(m.mine ? name : L("askwin.you")).font(.system(size: 11)).foregroundStyle(Color.csFaint)
                let files = l.j["files"].array.compactMap(\.string)
                Text(([l.text] + files).filter { !$0.isEmpty }.joined(separator: "\n"))
                    .font(.system(size: 14)).textSelection(.enabled).fixedSize(horizontal: false, vertical: true)
                    .padding(.horizontal, 12).padding(.vertical, 8)
                    .background(RoundedRectangle(cornerRadius: 14, style: .continuous).fill(Color.csMine))
                marks(l)
            }
            .frame(maxWidth: .infinity, alignment: .trailing).padding(.leading, 60)
        case "claude":
            VStack(alignment: .leading, spacing: 3) {
                Text(l.text).font(.system(size: 14)).textSelection(.enabled).fixedSize(horizontal: false, vertical: true)
                marks(l)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        case "note" where l.j["kind"].string == "turn":
            let took = l.j["ms"].int.map { Dur.rough(Double($0) / 1000) }
            let s = l.j["outcome"].string == "stopped"
                ? (took.map { L("end.stopped %@", $0) } ?? L("end.stoppedQuick"))
                : (took.map { L("end.done %@", $0) } ?? L("now.turnDone"))
            Text(Fmt.flat(s)).font(.system(size: 12)).foregroundStyle(Color.csFaint).frame(maxWidth: .infinity, alignment: .leading)
        default:
            EmptyView()
        }
    }

    /// “Too long — only the start and the end are kept”“N lines look like passwords, …” under a line.
    @ViewBuilder private func marks(_ l: AskWinLine) -> some View {
        if l.cut { Text(L("askwin.cut")).font(.system(size: 11)).foregroundStyle(Color.csFaint) }
        if l.masked > 0 {
            Text(m.mine ? L("askwin.maskedTheirs %lld", l.masked) : L("askwin.maskedMine %lld %@", l.masked, name))
                .font(.system(size: 11)).foregroundStyle(Color.csFaint)
        }
    }

    private func steps(_ ls: [AskWinLine]) -> some View {
        let key = "\(ls.first?.n ?? 0)"
        let opened = open.contains(key)
        let failed = ls.filter(\.error).count
        return VStack(alignment: .leading, spacing: 6) {
            Button {
                withAnimation(Motion.move) { if opened { open.remove(key) } else { open.insert(key) } }
            } label: {
                HStack(spacing: 6) {
                    Text(Timeline.summary(ls.compactMap(\.step))).font(.system(size: 12.5)).foregroundStyle(Color.csSecondary)
                    if failed > 0 { Text(L("fold.failed %lld", failed)).font(.system(size: 12.5)).foregroundStyle(Color.csRedText) }
                    Image(systemName: opened ? "chevron.up" : "chevron.down").font(.system(size: 10)).foregroundStyle(Color.csFaint)
                    Spacer(minLength: 0)
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            if opened {
                ForEach(ls) { l in stepRow(l) }
            }
        }
    }

    @ViewBuilder private func stepRow(_ l: AskWinLine) -> some View {
        if l.who == "cmd" {
            let out = "o\(l.n)"
            VStack(alignment: .leading, spacing: 4) {
                CommandBlock(command: l.j["command"].string ?? "")
                HStack(spacing: 8) {
                    if l.error { Text(L("step.failed")).foregroundStyle(Color.csRedText) }
                    if l.j["running"].bool == true { Text(L("askwin.running")).foregroundStyle(Color.csSecondary) }
                    if l.j["output"].string != nil {
                        Button(L(open.contains(out) ? "askwin.hideOutput" : "askwin.showOutput")) {
                            withAnimation(Motion.move) { if open.contains(out) { open.remove(out) } else { open.insert(out) } }
                        }
                        .buttonStyle(.plain).foregroundStyle(Color.csOrangeText)
                    }
                }
                .font(.system(size: 12))
                if open.contains(out), let o = l.j["output"].string {
                    ScrollView(.horizontal) {
                        Text(o).font(.system(size: 12, design: .monospaced)).textSelection(.enabled)
                            .fixedSize(horizontal: true, vertical: true).padding(10)
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(RoundedRectangle(cornerRadius: 10, style: .continuous).fill(Color.csInset))
                }
                marks(l)
            }
        } else if let s = l.step {
            VStack(alignment: .leading, spacing: 2) {
                HStack(spacing: 6) {
                    Text(Self.stepWord(s.kind)).foregroundStyle(Color.csSecondary)
                    if let f = s.file ?? s.what { Text(f).foregroundStyle(Color.csText).lineLimit(2).textSelection(.enabled) }
                    if s.error { Text(L("step.failed")).foregroundStyle(Color.csRedText) }
                }
                .font(.system(size: 12.5))
                marks(l)
            }
        }
    }

    static func stepWord(_ k: Timeline.Kind) -> String {
        switch k {
        case .run: L("tool.run")
        case .read: L("step.read")
        case .edit: L("step.edit")
        case .search: L("step.search")
        case .agent: L("step.agent")
        case .web: L("step.web")
        }
    }

    private func foot(_ s: String) -> some View {
        Text(s).font(.system(size: 12)).foregroundStyle(Color.csFaint).frame(maxWidth: .infinity).multilineTextAlignment(.center)
    }
}
