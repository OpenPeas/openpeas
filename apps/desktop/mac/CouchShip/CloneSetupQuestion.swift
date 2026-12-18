// The questions of waking the clone, one on a screen: two big cards, a little scene, ticks, ways to talk, a box to write
// in, the price list, the files. What each is and what may be done on it comes with it.

import PDFKit
import SwiftUI
import UniformTypeIdentifiers

struct CloneQuestionScreen: View {
    let s: CloneState
    let flow: CloneFlow
    let ans: CloneAnswer
    let width: CGFloat
    let sure: (CloneSetupPage.Sure) -> Void
    @FocusState private var focused: Bool
    @State private var reading = false
    @Environment(\.cloneTight) private var tight

    var body: some View {
        if let q = s.question, let id = q.id, !flow.moving {
            VStack(spacing: 0) {
                if q.kind == "insight" { insight(q) } else {
                    CloneWordsHead(above: q.above, title: q.title, sub: q.sub, s: s, flow: flow)
                    cards(q).padding(.top, top(q))
                }
                CloneProblem(text: flow.problem)
            }
            .fixedSize(horizontal: false, vertical: true)
            .frame(maxWidth: .infinity)
            .cloneKeys(keys(q), writing: focused)
            // Opened from the bar, the cursor goes in as well.
            .onChange(of: ans.writing) { _, on in if on { DispatchQueue.main.async { focused = true } } }
            .id(id)
            .transition(.asymmetric(insertion: .opacity.combined(with: .offset(y: Motion.reduce ? 0 : 10)), removal: .opacity))
        } else {
            VStack(spacing: 0) {
                if let above = s.question?.above, !flow.moving {
                    Text(above).font(.system(size: 16)).foregroundStyle(Color.csFaint).multilineTextAlignment(.center).padding(.top, 20)
                }
                CloneThinking()
                CloneProblem(text: flow.problem)
            }
            .cloneKeys(CloneKeys(here: s.here, at: .constant(nil), cards: 0, columns: 1, press: [], go: {}, escape: flow.close))
            .transition(.opacity)
        }
    }

    // ------------------------------------------------------------------ the keys

    /// What is under the cards, in order: each is also reached with the arrows.
    private enum Extra { case notSay, quiet, reroll, own, projects }
    private func extras(_ q: CloneQuestion) -> [Extra] {
        var l: [Extra] = []
        if ["gender", "age"].contains(q.kind) { l = [.notSay, .quiet] }
        if q.canReroll { l.append(.reroll) }
        if Self.offersOwn(q) { l.append(.own) }
        if q.kind == "work_what", q.projects == "offer", hasProjects { l.append(.projects) }
        return l
    }
    private func at(_ q: CloneQuestion, _ e: Extra) -> Bool { extras(q).firstIndex(of: e).map { ans.at == q.options.count + $0 } ?? false }
    private func press(_ q: CloneQuestion, _ e: Extra) {
        switch e {
        case .notSay: flow.answer(q, keepQuiet: ans.keepQuiet)
        case .quiet: ans.keepQuiet.toggle()
        case .reroll: flow.tell("clone.setup.reroll")
        case .own: write()
        case .projects: look()
        }
    }

    private func keys(_ q: CloneQuestion) -> CloneKeys {
        let size = Self.size(q), w = min(width - 48, 880)
        let n = size.map { CloneGrid.columns(w, count: q.options.count, width: $0.width, least: $0.least, gap: $0.gap, most: Self.most(q, $0)) }
            ?? (q.kind == "tone" || q.kind == "tone_work" ? CloneGrid.columns(w, count: q.options.count, width: 272, least: 210, gap: 14, most: 3) : q.options.count)
        let go = CloneGo(s: s, q: q, ans: ans, flow: flow)
        let cards = q.kind == "insight" ? 0 : q.options.count
        let bare = !["insight", "free", "free_work", "materials"].contains(q.kind)
        return CloneKeys(
            here: s.here, at: Binding(get: { ans.at }, set: { ans.at = $0 }), cards: cards, columns: max(1, n),
            // On the one picked already, where picking does not go on by itself: Return goes on.
            press: bare ? q.options.indices.map { i in { if !q.many, go.shows, go.ready, ans.picked == [i] { go.run() } else { tap(q, i) } } } + extras(q).map { e in { press(q, e) } } : [],
            many: q.many,
            go: {
                if q.kind == "insight" { agree(q) } else if q.kind == "materials" { flow.answer(q) } else if go.shows { go.run() } else if s.canNext { flow.next(s.here) } else if ans.at == nil { ans.at = 0 }
            },
            escape: flow.close)
    }

    // ------------------------------------------------------------------ the cards

    /// From the words to what is picked.
    private func top(_ q: CloneQuestion) -> CGFloat {
        if tight > 0 { return 20 }
        return switch q.kind {
        case "tone", "tone_work": 26
        default: Self.size(q)?.top ?? 30
        }
    }

    static func size(_ q: CloneQuestion) -> CloneCardSize? {
        switch q.kind {
        case "gender": .word
        case "age": .small
        case "either", "work_fork": .big
        case "scene", "hobby_more", "view": .said
        case "work_what", "price": .line(230)
        case "work_kind": .line(250)
        case "does", "pro": .line(270)
        default: nil
        }
    }

    /// One of his own where none fits; on the quick ones (either of two, a little scene) he can only skip.
    static func offersOwn(_ q: CloneQuestion) -> Bool {
        q.canWrite && ["hobbies", "tone", "tone_work", "work_what", "work_kind", "serves", "does"].contains(q.kind)
    }

    static func ownWords(_ q: CloneQuestion) -> String { ["tone", "tone_work"].contains(q.kind) ? "clone.ownTone" : q.kind == "does" ? "clone.ownDoes" : "clone.own" }

    /// Four stand in one row: two and two are so high that what is under them goes out of sight.
    private static func most(_ q: CloneQuestion, _ z: CloneCardSize) -> Int { z == .small || q.options.count == 4 ? 4 : 3 }

    private func on(_ i: Int) -> Bool { ans.picked.contains(i) }

    private func tap(_ q: CloneQuestion, _ i: Int) {
        guard flow.sentFrom == nil else { return }
        if q.many { return ans.tick(i) }
        ans.picked = [i]
        switch q.kind {
        case "gender", "age", "price": break
        // Letting it judge for him is asked once more.
        case "pro": if i == 0 { flow.answer(q, chose: [0]) } else { sure(.pro) }
        default: flow.answer(q, chose: [i])
        }
    }

    @ViewBuilder private func cards(_ q: CloneQuestion) -> some View {
        VStack(spacing: 0) {
            switch q.kind {
            case "free", "free_work":
                box(q, hint: L(q.kind == "free" ? "clone.freeHint" : "clone.freeWorkHint"), label: q.title)
            case "materials":
                CloneFiles(s: s, flow: flow)
            case "hobbies", "serves":
                CloneFlowRows { ForEach(q.options) { o in CloneChip(option: o, on: on(o.id), keyed: ans.at == o.id, mark: q.kind == "serves" ? 22 : 20) { tap(q, o.id) } } }
                    .frame(maxWidth: 860)
            case "tone", "tone_work":
                CloneGrid(width: 272, least: 210, gap: 14, most: 3) {
                    ForEach(q.options) { o in CloneToneCard(option: o, on: on(o.id), keyed: ans.at == o.id) { tap(q, o.id) } }
                }
                .frame(maxWidth: 880).opacity(s.thinking ? 0.45 : 1)
            default:
                let z = Self.size(q) ?? .line(270)
                CloneGrid(width: z.width, least: z.least, gap: z.gap, most: Self.most(q, z)) {
                    ForEach(q.options) { o in CloneCard(option: o, size: z, on: on(o.id), square: q.many, keyed: ans.at == o.id, line: q.options.count == 4 ? 8 : 11) { tap(q, o.id) } }
                }
                .frame(maxWidth: 880)
            }
            below(q)
        }
    }

    @ViewBuilder private func below(_ q: CloneQuestion) -> some View {
        if ["gender", "age"].contains(q.kind) {
            CloneLink(title: L("clone.notSay"), keyed: at(q, .notSay)) { press(q, .notSay) }.padding(.top, 8)
            CloneTickBox(title: L(q.kind == "gender" ? "clone.quietGender" : "clone.quietAge"), note: L("clone.quietNote"),
                         on: Binding(get: { ans.keepQuiet }, set: { ans.keepQuiet = $0 }), keyed: at(q, .quiet))
                .padding(.top, 22)
        }
        if q.kind == "price", ans.picked.first == 1 { prices(q).padding(.top, 22).transition(Motion.appear) }
        // Nothing is left of the room: they are in the bar instead (CloneBar), never cut off by it.
        if q.canReroll || Self.offersOwn(q), ans.writing || tight < 2 {
            if ans.writing {
                box(q, hint: "", label: L("clone.own"), least: 30).padding(.top, 18).transition(Motion.appear)
            } else {
                CloneFlowRows(gap: 8) {
                    if q.canReroll {
                        CloneLink(title: L(s.thinking ? "clone.rerolling" : "clone.reroll"), keyed: at(q, .reroll)) { press(q, .reroll) }.disabled(s.thinking)
                    }
                    if Self.offersOwn(q) {
                        CloneLink(title: L(Self.ownWords(q)), keyed: at(q, .own)) { press(q, .own) }
                    }
                }
                .padding(.top, ["hobbies", "serves"].contains(q.kind) ? 10 : 8)
            }
        }
        if q.kind == "work_what", hasProjects { projects(q).padding(.top, 14) }
    }

    /// Opened: the cursor is in it.
    private func write() {
        withAnimation(CloneMotion.move) { ans.writing = true }
        DispatchQueue.main.async { focused = true }
    }

    private func box(_ q: CloneQuestion, hint: String, label: String, least: CGFloat = 146) -> some View {
        let go = CloneGo(s: s, q: q, ans: ans, flow: flow)
        return CloneWrite(text: Binding(get: { ans.text }, set: { ans.text = $0 }), label: label, hint: hint, least: least, focused: $focused,
                          send: { go.run() }, escape: {
                              focused = false
                              if !["free", "free_work"].contains(q.kind), ans.words.isEmpty { withAnimation(CloneMotion.move) { ans.writing = false } }
                          })
            .frame(maxWidth: 640)
            .task { if ["free", "free_work"].contains(q.kind), await CloneKeyboard.settled() { focused = true } }
    }

    // ------------------------------------------------------------------ the projects on this computer

    /// None: there is nothing to look at, and nothing is offered. How many there are is known without looking into any.
    private var hasProjects: Bool { !flow.store.ui.mini.projects.isEmpty }

    @ViewBuilder private func projects(_ q: CloneQuestion) -> some View {
        switch hasProjects ? q.projects : "" {
        case "offer":
            VStack(spacing: 8) {
                Button(L("clone.projects")) { look() }.buttonStyle(CloneCapsule(kind: .gray, height: 40, font: 15, pad: 22)).disabled(reading)
                    .overlay(Capsule(style: .circular).strokeBorder(Color.csText.opacity(at(q, .projects) ? 0.55 : 0), lineWidth: 2).padding(-3))
                Text(L(reading ? "clone.projectsLooking" : "clone.projectsNote")).font(.system(size: 13)).foregroundStyle(Color.csFaint)
            }
        case "none":
            Text(L("clone.projectsNone")).font(.system(size: 14)).foregroundStyle(Color.csFaint)
        default: EmptyView()
        }
    }

    /// Looked at only when asked to, here and now.
    private func look() {
        reading = true
        flow.problem = nil
        Task {
            let r = await flow.send("clone.setup.projects")
            reading = false
            flow.problem = r.text
        }
    }

    // ------------------------------------------------------------------ “How you come across to me”

    private func sentence(_ q: CloneQuestion) -> String {
        ans.words.isEmpty ? q.options.first { $0.id == ans.insight }?.title ?? "" : ans.words
    }

    private func agree(_ q: CloneQuestion) {
        if ans.words.isEmpty { flow.answer(q, chose: [ans.insight]) } else { flow.answer(q, text: ans.text) }
    }

    private func insight(_ q: CloneQuestion) -> some View {
        VStack(spacing: 0) {
            CloneWordsHeadExtras(s: s, flow: flow)
            VStack(spacing: 14) {
                Text(L("clone.insight")).wake(15, 20).foregroundStyle(Color.csFaint)
                Text(CloneWords.balanced(sentence(q), line: 17)).wake(tight > 1 ? 24 : 28, tight > 1 ? 33 : 40, .semibold, track: -0.4)
                    .contentTransition(.opacity).accessibilityAddTraits(.isHeader)
            }
            .multilineTextAlignment(.center).fixedSize(horizontal: false, vertical: true)
            .padding(.horizontal, 40).padding(.vertical, tight > 0 ? 18 : 36)
            .frame(maxWidth: 560)
            .background(RoundedRectangle(cornerRadius: 28, style: .continuous).fill(Color.cloneCard).shadow(color: CloneBlock.ink.opacity(0.04), radius: 1, y: 1).shadow(color: CloneBlock.ink.opacity(0.08), radius: 24, y: 18))
            .overlay(RoundedRectangle(cornerRadius: 28, style: .continuous).strokeBorder(Color.csText.opacity(0.10), lineWidth: 0.5))
            .padding(.top, tight > 0 ? 14 : 34)
            if ans.others {
                VStack(spacing: 10) {
                    Text(L("clone.insightOthers")).font(.system(size: 15)).foregroundStyle(Color.csFaint)
                    ForEach(q.options.filter { $0.id != ans.insight }) { o in
                        ClonePill(text: o.title) { withAnimation(CloneMotion.move) { ans.insight = o.id; ans.text = ""; ans.writing = false } }
                    }
                    if ans.writing {
                        CloneWrite(text: Binding(get: { ans.text }, set: { ans.text = $0 }), label: L("clone.own"), least: 30, focused: $focused,
                                   send: { agree(q) }, escape: { focused = false; if ans.words.isEmpty { ans.writing = false } })
                            .frame(maxWidth: 560)
                    } else {
                        CloneLink(title: L("clone.own")) { write() }
                    }
                }
                .padding(.top, tight > 0 ? 14 : 20).transition(Motion.appear)
            }
            HStack(spacing: 14) {
                if !ans.others { CloneButton(title: L("clone.insightNo"), kind: .gray) { withAnimation(CloneMotion.move) { ans.others = true }; if q.options.count < 2 { write() } } }
                CloneButton(title: L("clone.insightYes"), off: flow.sentFrom != nil) { agree(q) }
            }
            .padding(.top, tight > 0 ? 12 : ans.others ? 22 : 34)
            if tight < 2 { Text(L("clone.insightNote")).font(.system(size: 14)).foregroundStyle(Color.csFaint).multilineTextAlignment(.center).padding(.top, 14) }
        }
    }

    // ------------------------------------------------------------------ the price list

    private func prices(_ q: CloneQuestion) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            if let f = ans.file {
                HStack(spacing: 10) {
                    Text((f as NSString).lastPathComponent).font(.system(size: 16, weight: .semibold)).lineLimit(1).truncationMode(.middle)
                    Spacer(minLength: 8)
                    CloneLink(title: L("clone.fileOff")) { ans.file = nil }
                }
            } else {
                TextEditor(text: Binding(get: { ans.text }, set: { ans.text = $0 }))
                    .font(.system(size: 16)).lineSpacing(7).scrollContentBackground(.hidden).scrollDisabled(true).padding(.leading, -5).padding(.top, 3)
                    .frame(minHeight: 54, alignment: .top).fixedSize(horizontal: false, vertical: true)
                    .focused($focused).accessibilityLabel(L("clone.pricePaste"))
                    .onKeyPress(.escape) { focused = false; return .handled }
            }
            HStack(spacing: 10) {
                Text(L(ans.file == nil ? "clone.pricePaste" : "clone.priceFile")).font(.system(size: 14)).foregroundStyle(Color.csFaint).fixedSize(horizontal: false, vertical: true)
                Spacer(minLength: 8)
                Button(L("clone.priceChoose")) { pickList() }.buttonStyle(CloneCapsule(kind: .gray, height: 36, font: 14, pad: 18))
            }
        }
        .padding(.horizontal, 20).padding(.vertical, 16).frame(maxWidth: 560)
        .background(RoundedRectangle(cornerRadius: 22, style: .continuous).fill(Color.cloneTray))
        .overlay(RoundedRectangle(cornerRadius: 22, style: .continuous).strokeBorder(Color.cloneTrayEdge, lineWidth: 1.5).allowsHitTesting(false))
    }

    private func pickList() {
        let o = NSOpenPanel()
        o.canChooseDirectories = false
        o.allowsMultipleSelection = false
        guard o.runModal() == .OK, let u = o.url else { return }
        flow.problem = nil
        Task {
            // The core can't read a PDF: its words are taken out here and shown in the box, to be looked over.
            if ClonePDF.isOne(u) {
                if let t = await ClonePDF.words(u) { ans.file = nil; ans.text = String(t.prefix(4000)) } else { flow.problem = L("clone.err.notReadable") }
            } else {
                ans.file = u.path
            }
        }
    }
}

/// Why it can't think and what it did not keep, on the screen that has no question over its card.
private struct CloneWordsHeadExtras: View {
    let s: CloneState
    let flow: CloneFlow
    var body: some View {
        VStack(spacing: 10) {
            if !s.leftOut.isEmpty { Text(CloneReply.leftOut(s.leftOut)).foregroundStyle(Color.csRedText) }
            if let t = s.trouble {
                Text(t).lineSpacing(4).foregroundStyle(Color.csSecondary)
                CloneRetry(flow: flow, still: s.trouble != nil, height: 36, font: 14)
            }
        }
        .font(.system(size: 16)).multilineTextAlignment(.center).fixedSize(horizontal: false, vertical: true)
        .padding(.top, s.trouble == nil && s.leftOut.isEmpty ? 0 : 20)
    }
}

/// The words of a PDF, taken out on this Mac.
enum ClonePDF {
    static func isOne(_ u: URL) -> Bool { u.pathExtension.lowercased() == "pdf" }
    static func words(_ u: URL) async -> String? {
        await Task.detached(priority: .userInitiated) {
            guard let d = PDFDocument(url: u) else { return nil }
            var out = ""
            for i in 0..<min(d.pageCount, 300) {
                out += (d.page(at: i)?.string ?? "") + "\n"
                if out.count > 400_000 { break }
            }
            let t = out.trimmingCharacters(in: .whitespacesAndNewlines)
            return t.isEmpty ? nil : t
        }.value
    }
}

// ------------------------------------------------------------------ “Do you have anything written up?”

/// Files, folders and web pages given to it: dropped, picked or pasted, each with its “Can be sent”, off until he turns it on.
struct CloneFiles: View {
    let s: CloneState
    let flow: CloneFlow
    @State private var shelf: CloneShelf
    @State private var over = false
    /// The box for an address is open.
    @State private var linking = false

    init(s: CloneState, flow: CloneFlow) {
        self.s = s
        self.flow = flow
        _shelf = State(initialValue: CloneShelf(flow, type: "clone.setup.set"))
    }

    var body: some View {
        VStack(spacing: 0) {
            VStack(spacing: 12) {
                if s.files.isEmpty && shelf.reading.isEmpty {
                    Text(L("clone.filesDrop")).font(.system(size: 17)).foregroundStyle(Color.csSecondary)
                    buttons
                } else {
                    CloneFileRows(files: s.files, shelf: shelf, font: 16)
                    Text(L("clone.filesDrop")).font(.system(size: 14)).foregroundStyle(Color.csFaint).fixedSize(horizontal: false, vertical: true).frame(maxWidth: .infinity, alignment: .leading)
                    buttons.frame(maxWidth: .infinity, alignment: .leading)
                }
                if linking { ClonePageBox(shelf: shelf, font: 16) { withAnimation(CloneMotion.move) { linking = false } }.transition(Motion.appear) }
            }
            .padding(.horizontal, 22).padding(.vertical, 18)
            .frame(maxWidth: 520, minHeight: 150)
            .background(RoundedRectangle(cornerRadius: 22, style: .continuous).fill(over ? Color.clonePicked : Color.cloneTray))
            .overlay(RoundedRectangle(cornerRadius: 22, style: .continuous).strokeBorder(over ? Color.csOrange : Color.cloneMark, style: StrokeStyle(lineWidth: 1.5, dash: [6, 5])).allowsHitTesting(false))
            .contentShape(Rectangle())
            .modifier(CloneDrop(shelf: shelf, over: $over))
            // What giving it a file means, said as it is.
            VStack(spacing: 6) {
                Text(L("clone.filesNote"))
                Text(L("clone.filesHonest"))
            }
            .font(.system(size: 14)).lineSpacing(4).foregroundStyle(Color.csFaint).multilineTextAlignment(.center)
            .fixedSize(horizontal: false, vertical: true).frame(maxWidth: 560).padding(.top, 16)
        }
        .onChange(of: s.files) { _, f in shelf.settle(f) }
        .onChange(of: shelf.problem) { _, p in withAnimation(CloneMotion.move) { flow.problem = p } }
        .onAppear { if Arg.value("-CouchShipClone") == "link" { linking = true } }   // screenshots
    }

    private var buttons: some View {
        FlowLayout(spacing: 10) {
            Button(L("clone.filesChoose")) { CloneFilesPick.ask(shelf) }.buttonStyle(CloneCapsule(kind: .gray, height: 40, font: 15, pad: 22))
            if !linking { Button(L("clone.pageAdd")) { withAnimation(CloneMotion.move) { linking = true } }.buttonStyle(CloneCapsule(kind: .gray, height: 40, font: 15, pad: 22)) }
        }
        .fixedSize(horizontal: s.files.isEmpty && shelf.reading.isEmpty, vertical: false)
    }
}

@MainActor
enum CloneFilesPick {
    static func ask(_ shelf: CloneShelf) {
        let o = NSOpenPanel()
        o.canChooseDirectories = true
        o.allowsMultipleSelection = true
        if o.runModal() == .OK { shelf.add(o.urls) }
    }
}

/// Files and folders dropped on it, and a web page's address dragged from the browser.
struct CloneDrop: ViewModifier {
    let shelf: CloneShelf
    @Binding var over: Bool
    func body(content: Content) -> some View {
        content.onDrop(of: [.fileURL, .url], isTargeted: $over) { items in
            // All of one drop go together: one answer for them.
            let got = Dropped(items.count), all = DispatchGroup()
            for (n, i) in items.enumerated() {
                all.enter()
                _ = i.loadObject(ofClass: URL.self) { u, _ in
                    got.put(n, u)
                    all.leave()
                }
            }
            all.notify(queue: .main) { MainActor.assumeIsolated { shelf.add(got.urls) } }
            return true
        }
    }
}

/// What one drop brought, in its order; each comes on a thread of its own.
private final class Dropped: @unchecked Sendable {
    private let lock = NSLock()
    private var all: [URL?]
    init(_ n: Int) { all = Array(repeating: nil, count: n) }
    func put(_ n: Int, _ u: URL?) { lock.withLock { all[n] = u } }
    var urls: [URL] { lock.withLock { all.compactMap { $0 } } }
}

/// What it was given, a line each: what it is, whether it may be sent as it is, and off the list again.
struct CloneFileRows: View {
    let files: [CloneFile]
    let shelf: CloneShelf
    var font: CGFloat = 14
    /// Under a file, what more there is to say of it (in Settings: what it is about).
    var more: ((CloneFile) -> AnyView)?
    /// The one about to be taken off: asked first.
    @State private var going: String? = Arg.value("-CouchShipClone") == "fileSure" ? "~/Documents/产品介绍.pdf" : nil  // zh-ok: matches scenario fixture path

    var body: some View {
        VStack(spacing: 0) {
            ForEach(files) { f in
                if going == f.path {
                    CloneAskHere(ask: L("clone.fileQ %@", f.name), note: L(f.page ? "clone.pageQNote" : "clone.fileQNote"), yes: L("clone.fileOff"), go: {
                        going = nil
                        shelf.off(f)
                    }, no: { withAnimation(CloneMotion.move) { going = nil } })
                        .padding(.vertical, 12)
                } else {
                    row(f)
                    if let more { more(f) }
                }
                Rectangle().fill(Color.csLine).frame(height: 1)
            }
            ForEach(Array(shelf.reading.enumerated()), id: \.offset) { _, n in
                HStack(spacing: 8) {
                    Spinner(size: .mini)
                    Text(L(n.contains("://") ? "clone.pageReading %@" : "clone.filesReading %@", n)).font(.system(size: font - 1)).foregroundStyle(Color.csSecondary).lineLimit(1).truncationMode(.middle)
                    Spacer(minLength: 0)
                }
                .padding(.vertical, 12)
            }
        }
    }

    private func row(_ f: CloneFile) -> some View {
        HStack(alignment: .top, spacing: 10) {
            VStack(alignment: .leading, spacing: 3) {
                Text(f.name).font(.system(size: font, weight: .semibold)).lineLimit(2).fixedSize(horizontal: false, vertical: true).help(f.path)
                if f.page { under(f) }
                if let n = f.note { Text(n).font(.system(size: 13)).foregroundStyle(Color.csRedText).fixedSize(horizontal: false, vertical: true) }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            Toggle(isOn: Binding(get: { shelf.sends(f) }, set: { shelf.let_(f, go: $0) })) {
                Text(L("clone.canSend")).font(.system(size: 13)).foregroundStyle(Color.csSecondary)
            }
            .toggleStyle(.switch).tint(Color.csGreen).controlSize(.small).fixedSize()
            .accessibilityLabel(f.name + ", " + L("clone.canSend"))
            Button { withAnimation(CloneMotion.move) { going = f.path } } label: {
                Image(systemName: "xmark").font(.system(size: 11, weight: .bold)).foregroundStyle(Color.csFaint).frame(width: 24, height: 24).contentShape(Rectangle())
            }
            .buttonStyle(.plain).help(L("clone.fileOff")).accessibilityLabel(L("clone.fileOff") + " " + f.name)
        }
        .padding(.vertical, 11)
    }

    /// Which address, which day it was read, and “Read it again”.
    private func under(_ f: CloneFile) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(verbatim: f.path.replacingOccurrences(of: "https://", with: "")).font(.system(size: 12)).foregroundStyle(Color.csSecondary)
                .fixedSize(horizontal: false, vertical: true).textSelection(.enabled)
            HStack(spacing: 8) {
                if let d = f.fetched { Text(L("clone.pageRead %@", Fmt.day(d))).font(.system(size: 12)).foregroundStyle(Color.csSecondary) }
                if shelf.again == f.path { Spinner(size: .mini) } else {
                    Button(L("clone.pageAgain")) { shelf.again(f) }.buttonStyle(.plain).font(.system(size: 12, weight: .semibold)).foregroundStyle(Color.csText)
                        .accessibilityLabel(L("clone.pageAgain") + " " + f.name)
                }
            }
            .fixedSize()
        }
    }
}

/// The address of a web page, pasted or typed; Return reads it.
struct ClonePageBox: View {
    let shelf: CloneShelf
    var font: CGFloat = 14
    let close: () -> Void
    @State private var text = ""
    @FocusState private var on: Bool
    private var busy: Bool { shelf.reading.contains { $0.contains("://") } }

    var body: some View {
        HStack(spacing: 8) {
            TextField("", text: $text, prompt: Text(verbatim: "example.com/about").foregroundStyle(Color.csFaint))
                .textFieldStyle(.plain).font(.system(size: font)).focused($on).onSubmit(go)
                .onKeyPress(.escape) { close(); return .handled }
                .accessibilityLabel(L("clone.pageAdd"))
                .padding(.horizontal, 14).frame(height: 38)
                .background(RoundedRectangle(cornerRadius: Corner.button, style: .continuous).fill(Color.csCard))
                .overlay(RoundedRectangle(cornerRadius: Corner.button, style: .continuous).strokeBorder(on ? Color.csOrange : Color.csLine, lineWidth: on ? 1.5 : 1))
            Button(L("clone.pageTake"), action: go).buttonStyle(PillStyle(kind: text.isEmpty || busy ? .disabled : .soft, height: 38, font: 14)).fixedSize().disabled(text.isEmpty || busy)
        }
        .onAppear { if !CloneStill.on { on = true } }
    }

    private func go() {
        guard !busy else { return }
        shelf.add(page: text) {
            text = ""
            close()
        }
    }
}
