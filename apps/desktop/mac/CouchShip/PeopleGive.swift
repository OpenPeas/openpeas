import SwiftUI
import UniformTypeIdentifiers

// Handing a matter off to someone. Entered from the composer's "Hand off a task" action, laid over the conversation.
// Hand off to a person (`give`): like the new-task page, with the avatar in the middle, "Hand off to {name}", a project pill (system menu),
// and the same composer as a new task underneath (plus, round send button);
// on send a green tick shows at once, then the "write the hand-off" page opens.
// Write the hand-off (`give:{draft}`): like a task conversation: what I said, then what my clone does step by step (reading and searching folded into one line), then its questions to me (ticked in place), then the finished matter card with
// "Send to {name}". The composer underneath adds a sentence before it is written, and tells the clone what to change afterwards. Drafts of a changed request (after sending) are also viewed and sent on this page.
// All of it is handed to this computer: `people.ask.run` (draft start / answer / skip / aside / revise / retry), `people.ask.send`, `people.ask.drop`.

struct PeopleGive: View {
    let store: StateStore
    let route: MainRoute
    let s: PeopleState
    let peer: String
    /// A draft being written (`give:{id}`); nil: a new one.
    let draftId: String?
    @State private var said = ""
    @State private var project: String?
    @State private var noProject = false
    @State private var files: [URL] = []
    @State private var sending = false
    @State private var started = false
    @State private var problem: String?
    @FocusState private var writing: Bool

    private var name: String { s.person(peer)?.shown ?? "·" }

    var body: some View {
        let book = AskBook(store.people)
        Group {
            if let id = draftId {
                if let d = book.draft(id) ?? book.asks.lazy.flatMap(\.drafts).first(where: { $0.id == id }) {
                    PeopleDraftPage(store: store, route: route, s: s, d: d)
                } else if let f = PeopleGive.fresh[id], Date().timeIntervalSince(f.at) < 30 {
                    // Started a moment ago: what I said, and my clone beginning.
                    VStack(alignment: .leading, spacing: 12) {
                        PageBar(title: PT("ask.to", ["name": name]), onCard: true) { route.closePerson() }
                        Text(f.said).font(.system(size: 14)).padding(.horizontal, 12).padding(.vertical, 8)
                            .background(RoundedRectangle(cornerRadius: 16, style: .continuous).fill(Color.csMine))
                            .frame(maxWidth: .infinity, alignment: .trailing)
                        HStack(spacing: 6) { ProgressView().controlSize(.small); Text(PT("ask.looking")).font(.system(size: 13)).foregroundStyle(Color.csSecondary) }
                        Spacer()
                    }
                    .padding(14).cardBox(radius: 22)
                } else {
                    VStack {
                        PageBar(title: PT("ask.to", ["name": name]), onCard: true) { route.closePerson() }
                        Spacer()
                        Text(PT("ask.in.openFailed")).font(.system(size: 14)).foregroundStyle(Color.csSecondary)
                        Spacer()
                    }
                    .padding(14).cardBox(radius: 22)
                }
            } else {
                start
            }
        }
    }

    // ---- Hand off to a person: like the new-task page (avatar, "Hand off to {name}", project pill, composer underneath)

    private var projects: [ProjectInfo] {
        store.ui.mini.projects.filter(\.exists).sorted { ($0.lastUsed ?? .distantPast) > ($1.lastUsed ?? .distantPast) }
    }

    private var start: some View {
        let list = projects
        let picked = project.flatMap { p in list.first { $0.id == p } } ?? (noProject ? nil : list.first)
        let ready = !said.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && (picked != nil || noProject || list.isEmpty)
        let who = s.person(peer)
        return VStack(spacing: 10) {
            HStack {
                Button { route.closePerson() } label: { RoundIcon(symbol: "xmark") }
                    .buttonStyle(.plain).help(PT("ask.think")).accessibilityLabel(L("mini.back"))
                    .keyboardShortcut(.cancelAction)
                Spacer()
            }
            .padding(.horizontal, 10).padding(.top, 8)
            ScrollView {
                VStack(spacing: 0) {
                    Spacer(minLength: 16)
                    PeopleFace(path: who?.face, name: name, email: who?.email, size: 72)
                    Text(PT("ask.to", ["name": name])).font(.system(size: 22, weight: .bold)).padding(.top, 10)
                    Menu {
                        ForEach(list) { p in
                            Button { (project, noProject) = (p.id, false) } label: {
                                if picked?.id == p.id && !noProject { Label(Fmt.project(p.name), systemImage: "checkmark") } else { Text(Fmt.project(p.name)) }
                            }
                        }
                        if !list.isEmpty { Divider() }
                        Button(PT("ask.skipProject")) { (project, noProject) = (nil, true) }
                    } label: {
                        Text((picked.map { PT("ask.inProject", ["name": Fmt.project($0.name)]) } ?? PT("ask.noProjectChip")) + " ›")
                            .font(.system(size: 13, weight: .medium)).lineLimit(1)
                            .foregroundStyle(Color.csText).padding(.horizontal, 12).frame(height: 30)
                        .background(Capsule().fill(Color.csInset)).overlay(Capsule().strokeBorder(Color.csLine, lineWidth: 1))
                    }
                    .menuStyle(.borderlessButton).menuIndicator(.hidden).fixedSize().padding(.top, 10)
                    .accessibilityIdentifier("people.give.project")
                    Text(PT("ask.entrustHow")).font(.system(size: 12)).foregroundStyle(Color.csSecondary)
                        .multilineTextAlignment(.center).fixedSize(horizontal: false, vertical: true).padding(.top, 8).padding(.horizontal, 30)
                    Spacer(minLength: 16)
                }
                .frame(maxWidth: .infinity)
            }
            VStack(alignment: .leading, spacing: 6) {
                if !files.isEmpty { PickedFiles(files: $files).disabled(sending) }
                if let problem { Text(problem).font(.system(size: 12)).foregroundStyle(Color.csRedText).fixedSize(horizontal: false, vertical: true) }
                if sending && !files.isEmpty { Text(PT("ask.filesSending")).font(.system(size: 12)).foregroundStyle(Color.csSecondary) }
                // The words on top, "＋" and the round button on the line under them, as the new task's box.
                VStack(alignment: .leading, spacing: 4) {
                    WriteArea(text: $said, label: PT("ask.sayHint", ["name": name]), hint: PT("ask.sayHint", ["name": name]), focused: $writing,
                              send: { if ready && !sending { begin(picked) } }, id: "people.give.write")
                    HStack(spacing: 6) {
                        Button { pick() } label: {
                            Image(systemName: "plus").font(.system(size: 15, weight: .semibold)).foregroundStyle(Color.csSecondary).frame(width: 30, height: 30)
                        }
                        .buttonStyle(.plain).disabled(sending).help(PT("ask.addFiles")).accessibilityIdentifier("people.give.addFiles")
                        Spacer()
                        SendRound(state: started ? .done : sending ? .busy : ready ? .ready : .off, help: PT("ask.letWrite")) { begin(picked) }
                    }
                }
                .modifier(WriteBoxLook())
            }
            .padding(.horizontal, 14).padding(.bottom, 14)
        }
        .cardBox(radius: 22)
        .accessibilityIdentifier("people.give.start")
        .onAppear {
            writing = true
            // Screenshots (scripts/scenarios_people.py).
            if files.isEmpty { files = store.people["_give_files"].array.compactMap { $0.string.map { URL(fileURLWithPath: $0) } } }
        }
        // Dropped anywhere on the page, or pasted while writing.
        .background(PasteCatcher { urls in if !sending { problem = AskPick.add(urls, to: &files) } })
        .onDrop(of: [.fileURL], isTargeted: nil) { items in
            guard !sending else { return false }
            for i in items {
                _ = i.loadObject(ofClass: URL.self) { u, _ in
                    if let u { Task { @MainActor in if let bad = AskPick.add([u], to: &files) { problem = bad } } }
                }
            }
            return true
        }
    }

    private func pick() {
        let o = NSOpenPanel()
        (o.allowsMultipleSelection, o.canChooseDirectories) = (true, false)
        o.allowedContentTypes = AskPick.types.compactMap { UTType(filenameExtension: $0) }
        guard o.runModal() == .OK else { return }
        problem = AskPick.add(o.urls, to: &files)
    }

    /// Handed to this computer: a tick at once, then the "write the hand-off" page of this draft, not back
    /// to the conversation. With files: once they are up, so what did not go is said here with everything still filled in.
    private func begin(_ p: ProjectInfo?) {
        let text = said.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty, !sending, !started else { return }
        let id = "dr_" + UUID().uuidString.lowercased().replacingOccurrences(of: "-", with: "")
        var a: [String: Any] = ["type": "people.ask.run", "what": "draft", "step": "start", "turn": 1, "to": peer, "peer": peer,
                                "draft_id": id, "said": text]
        if let p, !noProject { (a["project"], a["project_name"]) = (p.id, p.name) }
        let open = {
            PeopleGive.fresh[id] = (text, Date())
            withAnimation(Motion.move) { started = true }
            NSHapticFeedbackManager.defaultPerformer.perform(.levelChange, performanceTime: .now)
            Task {
                try? await Task.sleep(for: .milliseconds(350))
                (said, files, started) = ("", [], false)
                if route.peopleSub == "give" { route.peopleSub = "give:\(id)" }
            }
        }
        guard !files.isEmpty else {
            store.act(a)
            open()
            return
        }
        a["files"] = files.map(\.path)
        (sending, problem) = (true, nil)
        Task {
            let r = await PeopleCall.run(store, a, timeout: 600)
            sending = false
            guard r["ok"].bool == true else { problem = AskPick.failed(r); return }
            open()
        }
    }

    /// Drafts started here a moment ago, not come back from the core yet: what I said, when (the page waits for it
    /// instead of saying it is gone).
    @MainActor static var fresh: [String: (said: String, at: Date)] = [:]
}

/// The round send button of a writing box: grey when there is nothing to send, turning while it goes, a green tick when sent.
struct SendRound: View {
    enum State { case off, ready, busy, done }
    let state: State
    let help: String
    let send: () -> Void
    var body: some View {
        Button(action: send) {
            ZStack {
                Circle().fill(state == .done ? Color.csGreen : state == .off ? Color.csDotGray : Color.csOrange)
                switch state {
                case .busy: ProgressView().controlSize(.small).tint(.white)
                case .done: Image(systemName: "checkmark").font(.system(size: 14, weight: .bold)).foregroundStyle(.white)
                default: Image(systemName: "arrow.up").font(.system(size: 14, weight: .bold)).foregroundStyle(.white)
                }
            }
            .frame(width: 32, height: 32)
        }
        .buttonStyle(.plain).disabled(state != .ready).help(help).accessibilityLabel(help)
        .accessibilityIdentifier("people.give.send")
    }
}

/// A draft, the "write the hand-off" page: what I said, what my clone does step by
/// step, what it asks me (answered in place), the card it wrote with "Send to {name}"; the writing box under it adds a sentence
/// while it writes, says what to change once written.
struct PeopleDraftPage: View {
    let store: StateStore
    let route: MainRoute
    let s: PeopleState
    let d: AskDraft
    @State private var picks: [String: Set<String>] = [:]
    @State private var own: [String: String] = [:]
    @State private var say = ""
    @State private var full = false
    @State private var dropping = false
    @State private var problem: String?
    @State private var busy = false
    /// "Read N files" opened (by the step it starts at).
    @State private var openFold: Set<Int> = []
    @State private var qaOpen = false
    /// "Send to {name}": the tick at once; failed: "Send again".
    @State private var sent = false
    @State private var sendFailed = false
    @FocusState private var writing: Bool

    private var name: String { s.person(d.to)?.shown ?? "·" }
    private var t: AskText { AskText(now: Date().timeIntervalSince1970 * 1000, nameOf: { s.person($0)?.shown ?? "·" }) }
    private var written: Bool { d.stage == "ready" }

    var body: some View {
        VStack(spacing: 0) {
            PageBar(title: PT("ask.to", ["name": name]), small: AskText.short(d.projectName), onCard: true, back: { route.peopleSub = nil }) {
                Menu {
                    Button(PT("ask.drop1")) { dropping = true }
                } label: { RoundIcon(symbol: "ellipsis") }
                    .menuStyle(.borderlessButton).menuIndicator(.hidden).fixedSize().help(PT("ask.moreActs"))
            }
            .padding(.horizontal, 10).padding(.top, 8)
            ScrollViewReader { proxy in
                ScrollView {
                    VStack(alignment: .leading, spacing: 12) {
                        mine(d.said)
                        if !(d.brief["attachments"].array.isEmpty) { AskFiles(store: store, peer: d.to, of: ["draft_id": d.id], list: d.brief["attachments"]).frame(maxWidth: .infinity, alignment: .trailing) }
                        steps
                        if !d.qa.isEmpty { answered }
                        if d.stage == "asking" { questions.id("card") }
                        if written { writtenCard.id("card") }
                        if !d.trouble.isNull { trouble }
                        if let problem { Text(problem).font(.system(size: 12)).foregroundStyle(Color.csRedText) }
                        Color.clear.frame(height: 1).id("end")
                    }
                    .padding(.horizontal, 16).padding(.vertical, 12)
                }
                .onAppear { follow(proxy, animated: false) }
                .onChange(of: d.steps.count) { _, _ in follow(proxy) }
                .onChange(of: d.stage) { _, _ in follow(proxy) }
            }
            if let x = d.doing, d.trouble.isNull {
                HStack(spacing: 6) {
                    ProgressView().controlSize(.mini)
                    Text(x).font(.system(size: 12)).foregroundStyle(Color.csCloneGreen).lineLimit(1).truncationMode(.middle)
                    Spacer()
                }
                .padding(.horizontal, 18).padding(.bottom, 4)
            }
            bottom.padding(.horizontal, 14).padding(.bottom, 14).padding(.top, 4)
        }
        .cardBox(radius: 22)
        .accessibilityIdentifier("people.give")
    }

    /// To what needs me (the questions, the card) when it comes; else to the newest step.
    private func follow(_ proxy: ScrollViewProxy, animated: Bool = true) {
        let to = d.stage == "asking" || written ? "card" : "end"
        let anchor: UnitPoint = to == "card" ? .top : .bottom
        if animated { withAnimation(Motion.move) { proxy.scrollTo(to, anchor: anchor) } } else { proxy.scrollTo(to, anchor: anchor) }
    }

    private func mine(_ text: String) -> some View {
        Text(text).font(.system(size: 14)).fixedSize(horizontal: false, vertical: true).textSelection(.enabled)
            .padding(.horizontal, 12).padding(.vertical, 8)
            .background(RoundedRectangle(cornerRadius: 16, style: .continuous).fill(Color.csMine))
            .frame(maxWidth: .infinity, alignment: .trailing).padding(.leading, 60)
    }

    // ---- what my clone did, as a task's steps: what it read and searched folded into one line, its words as they are

    private enum Part: Identifiable {
        case looked(Int, [JSON])
        case said(Int, String)
        case mine(Int, String)
        var id: Int { switch self { case let .looked(i, _), let .said(i, _), let .mine(i, _): i } }
    }

    private var parts: [Part] {
        var out: [Part] = []
        var run: [JSON] = []
        var start = 0
        for (i, x) in d.steps.enumerated() {
            let k = x["kind"].string ?? ""
            if ["read", "search", "web"].contains(k) {
                if run.isEmpty { start = i }
                run.append(x)
                continue
            }
            if !run.isEmpty { out.append(.looked(start, run)); run = [] }
            if k == "say", let tx = x["text"].string { out.append(.said(i, tx)) }
            if k == "mine", let tx = x["text"].string { out.append(.mine(i, tx)) }
        }
        if !run.isEmpty { out.append(.looked(start, run)) }
        return out
    }

    private var steps: some View {
        VStack(alignment: .leading, spacing: 10) {
            ForEach(parts) { p in
                switch p {
                case let .mine(_, tx): mine(tx)
                case let .said(_, tx):
                    Text(tx).font(.system(size: 14)).fixedSize(horizontal: false, vertical: true).textSelection(.enabled)
                        .frame(maxWidth: .infinity, alignment: .leading)
                case let .looked(i, run):
                    let open = openFold.contains(i)
                    VStack(alignment: .leading, spacing: 4) {
                        Button {
                            withAnimation(Motion.move) { if open { openFold.remove(i) } else { openFold.insert(i) } }
                        } label: {
                            HStack(spacing: 4) {
                                Image(systemName: "doc.text.magnifyingglass").font(.system(size: 11))
                                Text(L("fold.read %lld", run.count)).font(.system(size: 12))
                                Image(systemName: open ? "chevron.down" : "chevron.right").font(.system(size: 9, weight: .semibold))
                            }
                            .foregroundStyle(Color.csSecondary).contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        if open {
                            ForEach(Array(run.enumerated()), id: \.offset) { _, x in
                                Text(x["file"].string ?? x["what"].string.map { "“\($0)”" } ?? "").font(.system(size: 12, design: .monospaced))
                                    .foregroundStyle(Color.csSecondary).lineLimit(1).truncationMode(.middle).padding(.leading, 16)
                            }
                        }
                    }
                }
            }
        }
    }

    /// The questions I answered, folded into "You answered N questions".
    private var answered: some View {
        VStack(alignment: .leading, spacing: 6) {
            Button { withAnimation(Motion.move) { qaOpen.toggle() } } label: {
                HStack(spacing: 4) {
                    Image(systemName: "checkmark").font(.system(size: 10, weight: .bold)).foregroundStyle(Color.csGreen)
                    Text(PT("ask.qaDone", ["n": d.qa.count])).font(.system(size: 12)).foregroundStyle(Color.csSecondary)
                    Image(systemName: qaOpen ? "chevron.up" : "chevron.down").font(.system(size: 9, weight: .semibold)).foregroundStyle(Color.csSecondary)
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            if qaOpen {
                VStack(alignment: .leading, spacing: 8) {
                    ForEach(Array(d.qa.enumerated()), id: \.offset) { _, q in
                        VStack(alignment: .leading, spacing: 2) {
                            Text(q["text"].string ?? "").font(.system(size: 13, weight: .semibold))
                            let picked = q["picks"].array.compactMap(\.string) + [q["own"].string].compactMap { $0 }
                            Text(picked.isEmpty ? PT("ask.qaNone") : picked.joined(separator: "、")).font(.system(size: 13)).foregroundStyle(Color.csOrangeText)
                        }
                    }
                }
                .padding(12).frame(maxWidth: .infinity, alignment: .leading).cardBox(radius: 14)
            }
        }
    }

    private var trouble: some View {
        HStack(spacing: 8) {
            Text(t.troubleLine(d.trouble)).font(.system(size: 13)).foregroundStyle(Color.csSecondary).fixedSize(horizontal: false, vertical: true)
            Spacer()
            Button(PT("ask.retry")) { call(["type": "people.ask.run", "what": "retry", "draft_id": d.id, "turn": d.turn]) }
                .buttonStyle(PillStyle(kind: .soft, height: 30, font: 13)).fixedSize()
        }
        .padding(12).cardBox(radius: 14, fill: .csInset)
    }

    // ---- what my clone asks first (the task's answer-a-question card, one question a block)

    private var questions: some View {
        let n = d.questions.count
        return VStack(alignment: .leading, spacing: 12) {
            HStack(spacing: 6) {
                Circle().fill(Color.csOrange).frame(width: 7, height: 7)
                Text(PT("ask.yourCloneAsksYou", ["n": n])).font(.system(size: 13, weight: .semibold)).foregroundStyle(Color.csOrangeText)
            }
            if d.split > 1 { Text(PT("ask.split", ["n": d.split])).font(.system(size: 13)).foregroundStyle(Color.csBody) }
            ForEach(Array(d.questions.enumerated()), id: \.element.id) { i, q in
                VStack(alignment: .leading, spacing: 6) {
                    Text(L("p.mac.nthQuestion %@ %@", "\(i + 1)", "\(n)")).font(.system(size: 12)).foregroundStyle(Color.csOrangeText)
                    Text(q.text).font(.system(size: 15, weight: .semibold)).fixedSize(horizontal: false, vertical: true)
                    if q.multi { Text(L("p.mac.canPickSeveral")).font(.system(size: 12)).foregroundStyle(Color.csSecondary) }
                    ForEach(q.options, id: \.label) { o in option(q, o) }
                    let mine = own[q.id] != nil
                    Button {
                        own[q.id] = mine ? nil : ""
                        if !mine { picks[q.id] = [] }
                    } label: {
                        HStack(spacing: 8) {
                            Image(systemName: mine ? "largecircle.fill.circle" : "circle").foregroundStyle(mine ? Color.csOrange : Color.csDotGray)
                            Text(PT("ask.review.own")).font(.system(size: 14))
                            Spacer()
                        }
                        .padding(.horizontal, 8).contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    if mine {
                        TextField("", text: Binding(get: { own[q.id] ?? "" }, set: { own[q.id] = $0 }), axis: .vertical).lineLimit(3...6).modifier(ShortField())
                    }
                }
                .padding(14).cardBox(radius: 16)
            }
            // "Send answers" under the questions, in place (the task's decision card), not at the bottom of the page.
            VStack(spacing: 6) {
                Button(left > 0 ? L("p.mac.leftToAnswer %@", "\(left)") : L("p.mac.sendAnswers")) { answer() }
                    .buttonStyle(PillStyle(kind: left > 0 ? .disabled : .primary, height: 40, font: 15)).disabled(left > 0 || busy).frame(maxWidth: .infinity)
                Text(PT(d.reviseOf == nil ? "ask.answerNote" : "ask.answerNoteEdit")).font(.system(size: 12)).foregroundStyle(Color.csFaint)
                if d.reviseOf == nil {
                    Button(PT("ask.skipAnswers")) { run(["step": "skip", "turn": d.turn + 1]) }.buttonStyle(.plain).font(.system(size: 13)).foregroundStyle(Color.csSecondary)
                }
            }
        }
    }

    private func option(_ q: AskDraftQ, _ o: AskOption) -> some View {
        let on = picks[q.id]?.contains(o.label) == true
        return Button {
            var p = picks[q.id] ?? []
            if q.multi { if on { p.remove(o.label) } else { p.insert(o.label) } } else { p = [o.label] }
            picks[q.id] = p
            own[q.id] = nil
        } label: {
            HStack(alignment: .top, spacing: 8) {
                Image(systemName: on ? (q.multi ? "checkmark.square.fill" : "checkmark.circle.fill") : (q.multi ? "square" : "circle"))
                    .foregroundStyle(on ? Color.csOrange : Color.csDotGray)
                VStack(alignment: .leading, spacing: 2) {
                    Text(o.label).font(.system(size: 14)).foregroundStyle(on ? Color.csOrangeText : Color.csText)
                    if let n = o.note { Text(n).font(.system(size: 12)).foregroundStyle(Color.csSecondary).fixedSize(horizontal: false, vertical: true) }
                }
                Spacer()
            }
            .padding(8).contentShape(Rectangle())
            .background(RoundedRectangle(cornerRadius: 10, style: .continuous).fill(on ? Color.csMild : .clear))
        }
        .buttonStyle(.plain)
    }

    private var left: Int {
        d.questions.filter { q in (picks[q.id] ?? []).isEmpty && (own[q.id]?.trimmingCharacters(in: .whitespaces).isEmpty ?? true) }.count
    }

    // ---- written: look before it goes

    private var writtenCard: some View {
        let b = d.brief
        let byItem = Dictionary(grouping: d.mismatches.filter { $0["item_id"].string != nil }, by: { $0["item_id"].string ?? "" })
        let changed = Dictionary(grouping: (d.changes ?? []).filter { $0["item_id"].string != nil }, by: { $0["item_id"].string ?? "" })
        return VStack(alignment: .leading, spacing: 12) {
            AskBlock(top: t.draftTop(d))
            VStack(alignment: .leading, spacing: 8) {
                Text(d.title).font(.system(size: 16, weight: .bold)).fixedSize(horizontal: false, vertical: true)
                Text(t.headLine(estimate: b["estimate"], due: b["due_at"], name: name, how: "draft")).font(.system(size: 12)).foregroundStyle(Color.csSecondary)
                if let one = AskText.str(b["one_line"]) { Text(one).font(.system(size: 15, weight: .semibold)).fixedSize(horizontal: false, vertical: true) }
                if let c = AskText.str(b["careful"]) {
                    Text(PT("ask.careful")).font(.system(size: 12, weight: .semibold)).foregroundStyle(Color.csOrangeText)
                    Text(c).font(.system(size: 13)).fixedSize(horizontal: false, vertical: true)
                }
            }
            .padding(14).frame(maxWidth: .infinity, alignment: .leading).cardBox(radius: 16, fill: .csInset)
            AskFiles(store: store, peer: d.to, of: ["draft_id": d.id], list: b["attachments"])
            VStack(alignment: .leading, spacing: 0) {
                HStack {
                    Text(PT("ask.howDone")).font(.system(size: 14, weight: .semibold))
                    Spacer()
                    Text(PT("ask.nItems", ["n": d.items.count])).font(.system(size: 12)).foregroundStyle(Color.csSecondary)
                }
                ForEach(Array(d.items.enumerated()), id: \.element.id) { k, i in
                    HStack(alignment: .firstTextBaseline, spacing: 10) {
                        AskMark(mark: "num", n: k + 1)
                        VStack(alignment: .leading, spacing: 3) {
                            Text(i.nice ? PT("ask.nicePar", ["x": i.text]) : i.text).font(.system(size: 14)).fixedSize(horizontal: false, vertical: true)
                            ForEach(Array((changed[i.id] ?? []).enumerated()), id: \.offset) { _, c in
                                Text(c["from"].isNull ? PT("ask.justAdded") : PT("ask.justWas", ["x": c["from"].string ?? ""]))
                                    .font(.system(size: 12)).foregroundStyle(Color.csOrangeText)
                            }
                            ForEach(Array((byItem[i.id] ?? []).enumerated()), id: \.offset) { _, x in
                                Text(AskText.mismatchLine(x)).font(.system(size: 12)).foregroundStyle(Color.csOrangeText)
                            }
                        }
                    }
                    .padding(.vertical, 7)
                }
            }
            .padding(14).cardBox(radius: 16)
            AskLinkRow(title: PT("ask.full"), value: (d.reviseVersion ?? 1) > 1 ? PT("ask.ver", ["n": d.reviseVersion ?? 1]) : nil) { withAnimation(Motion.move) { full.toggle() } }
                .padding(.horizontal, 14).cardBox(radius: 16)
            if full {
                let f = t.fullView(brief: b, items: d.items, name: name, how: "draft")
                VStack(alignment: .leading, spacing: 10) {
                    ForEach(f.sections) { s in
                        VStack(alignment: .leading, spacing: 4) {
                            Text(s.title).font(.system(size: 12, weight: .semibold)).foregroundStyle(Color.csSecondary)
                            ForEach(Array(s.lines.enumerated()), id: \.offset) { _, l in
                                Text((s.list == "num" ? "\(l.n ?? 0). " : s.list == "dot" ? "· " : "") + l.text).font(.system(size: 13)).fixedSize(horizontal: false, vertical: true)
                            }
                        }
                    }
                }
                .padding(14).frame(maxWidth: .infinity, alignment: .leading).cardBox(radius: 16)
            }
            sendButton
        }
    }

    /// "Send to {name}" in the card: a green tick at once, then back to the conversation (its top row says it came);
    /// not sent: why, and "Send again".
    private var sendButton: some View {
        VStack(spacing: 6) {
            if sendFailed { Text(PT("ask.sendFailed")).font(.system(size: 12)).foregroundStyle(Color.csRedText) }
            Button {
                send()
            } label: {
                HStack(spacing: 6) {
                    if sent { Image(systemName: "checkmark").font(.system(size: 14, weight: .bold)) }
                    Text(sent ? PT("ask.sentDone", ["name": name]) : sendFailed ? PT("ask.sendAgain") : PT("ask.sendTo", ["name": name]))
                }
                .frame(maxWidth: .infinity)
            }
            .buttonStyle(PillStyle(kind: sent ? .soft : .primary, height: 40, font: 15)).disabled(busy || sent)
            .accessibilityIdentifier("people.give.sendTo")
        }
    }

    private func send() {
        guard !sent else { return }
        withAnimation(Motion.move) { (sent, sendFailed) = (true, false) }
        NSHapticFeedbackManager.defaultPerformer.perform(.levelChange, performanceTime: .now)
        Task {
            var x: [String: Any] = ["type": "people.ask.send", "draft_id": d.id, "peer": d.to]
            x["peer"] = d.to
            let r = await PeopleCall.run(store, x, timeout: 40)
            if r["ok"].bool == true {
                try? await Task.sleep(for: .milliseconds(900))
                if route.peopleSub == "give:\(d.id)" { route.peopleSub = nil }
            } else {
                withAnimation(Motion.move) { (sent, sendFailed) = (false, true) }
            }
        }
    }

    // ---- the bottom

    @ViewBuilder private var bottom: some View {
        if dropping {
            VStack(alignment: .leading, spacing: 8) {
                Text(PT("ask.dropTitle")).font(.system(size: 15, weight: .semibold))
                Text(PT("ask.dropBody", ["name": name])).font(.system(size: 13)).foregroundStyle(Color.csSecondary).fixedSize(horizontal: false, vertical: true)
                HStack(spacing: 8) {
                    Spacer()
                    Button(PT("ask.think")) { dropping = false }.buttonStyle(PillStyle(kind: .white, height: 34, font: 14))
                    Button(PT("ask.drop1")) { call(["type": "people.ask.drop", "draft_id": d.id]) { route.closePerson() } }.buttonStyle(PillStyle(kind: .danger, height: 34, font: 14))
                }
            }
        } else if !sent {
            // Before it is written: a sentence it uses as it writes; written: what to change (as "Change"); changing: wait.
            let hint = PT(written ? "ask.writeChange" : "ask.writeAside")
            let open = d.stage != "revising" && !busy
            HStack(alignment: .bottom, spacing: 6) {
                WriteArea(text: $say, label: hint, hint: hint, focused: $writing, send: talk, id: "people.give.say", low: true)
                SendRound(state: busy ? .busy : open && !empty ? .ready : .off, help: hint, send: talk)
            }
            .modifier(WriteBoxLook())
        }
    }

    private var empty: Bool { say.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }

    private func talk() {
        let x = say.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !x.isEmpty, d.stage != "revising", !busy else { return }
        if written {
            revise(x)
        } else {
            run(["step": "aside", "turn": d.turn, "text": x]) { say = "" }
        }
    }

    private func answer() {
        let answers: [[String: Any]] = d.questions.map { q in
            if let o = own[q.id], !o.trimmingCharacters(in: .whitespaces).isEmpty { return ["question_id": q.id, "picks": [String](), "text": o] }
            return ["question_id": q.id, "picks": q.options.map(\.label).filter { picks[q.id]?.contains($0) == true }]
        }
        run(["step": "answer", "turn": d.turn + 1, "answers": answers])
    }

    private func revise(_ said: String) {
        var a: [String: Any] = ["step": "revise", "turn": d.turn + 1, "to": d.to, "said": said, "brief": d.brief.any]
        if let x = d.project { a["project"] = x }
        if let x = d.projectName { a["project_name"] = x }
        if let r = d.reviseOf { (a["ask_id"], a["revise_of"]) = (r, ["ask_id": r]) }
        run(a) { say = "" }
    }

    private func run(_ a: [String: Any], then: @escaping () -> Void = {}) {
        var x = a
        (x["type"], x["what"], x["draft_id"]) = ("people.ask.run", "draft", d.id)
        call(x, then: then)
    }

    private func call(_ a: [String: Any], then: @escaping () -> Void = {}) {
        busy = true
        Task {
            var x = a
            x["peer"] = d.to
            let r = await PeopleCall.run(store, x, timeout: 40)
            busy = false
            if r["ok"].bool == true { problem = nil; then() } else { problem = AskText.str(r["result"]["card_text"]) ?? PT("ask.notSaved") }
        }
    }
}
