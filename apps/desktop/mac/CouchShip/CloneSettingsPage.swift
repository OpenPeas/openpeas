// “Your clone”: what was said while waking it, and what it may do, changed afterwards (docs/screens/desktop-clone-settings.md).
// A card a group, as on Settings; a change counts at once and says “Saved” under itself. What opens a list has a page of its
// own (CloneSettingsLists.swift). The whole page scrolls, nothing in it does.

import AppKit
import SwiftUI

/// Me, on top of Settings: “Change your picture” or a click on the picture changes it, “Rename” the name.
struct AccountCard: View {
    let store: StateStore
    @State private var edit: CloneEdit
    @State private var renaming = Arg.value("-CouchShipAccount") == "rename"   // screenshots
    @State private var name = ""
    @State private var hover = false
    @State private var over = false
    @State private var busy = false
    @FocusState private var typing: Bool

    init(store: StateStore) {
        self.store = store
        _edit = State(initialValue: CloneEdit(store))
    }

    var body: some View {
        let p = store.clone.profile, mail = p["email"].string ?? "", name = edit.value("name", p["name"].string ?? "")
        let known = !name.isEmpty || !mail.isEmpty, can = p["editable"].bool ?? false
        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 14) {
                if known {
                    picture(name.isEmpty ? mail : name, can: can)
                    if renaming {
                        TextField("", text: $name).modifier(ShortField(bad: long)).focused($typing).onSubmit(save).onExitCommand { renaming = false }
                            .accessibilityLabel(L("apd3.rename"))
                        Button(L("apd3.save"), action: save).buttonStyle(PillStyle(kind: .gray, height: 30, font: 13)).fixedSize().disabled(long || words.isEmpty)
                    } else {
                        VStack(alignment: .leading, spacing: 2) {
                            if !name.isEmpty { Text(name).font(.system(size: 17, weight: .semibold)) }
                            if !mail.isEmpty { Text(verbatim: mail).font(.system(size: 13)).foregroundStyle(Color.csSecondary) }
                        }
                        .fixedSize(horizontal: false, vertical: true).textSelection(.enabled)
                        Spacer(minLength: 0)
                        if can {
                            change
                            Button(L("apd3.rename")) {
                                self.name = name
                                renaming = true
                                typing = true
                            }
                            .buttonStyle(PillStyle(kind: .gray, height: 30, font: 13)).fixedSize()
                        }
                    }
                } else {
                    Image(systemName: "person.crop.circle").font(.system(size: 40, weight: .light)).foregroundStyle(Color.csFaint).frame(width: 56, height: 56).accessibilityHidden(true)
                    Text(L("cset.noAccount")).font(.system(size: 14)).foregroundStyle(Color.csSecondary).fixedSize(horizontal: false, vertical: true)
                    Spacer(minLength: 0)
                }
            }
            .padding(.horizontal, 16).padding(.vertical, 14)
            .cardBox()
            if known { note(can) }
        }
        .accessibilityElement(children: .contain)
        .onAppear { CloneFace.shared.load(store) }
        // Changed on the phone a minute ago: the core reads it again now, the new one comes in the state.
        .task { _ = try? await store.client.action(json: Data(#"{"type":"profile.avatar"}"#.utf8)) }
        .onChange(of: store.clone.profile) { _, _ in CloneFace.shared.load(store) }
    }

    private var words: String { name.trimmingCharacters(in: .whitespacesAndNewlines) }
    private var long: Bool { words.count > 20 }

    @ViewBuilder private func note(_ can: Bool) -> some View {
        let wrong = edit.problem?.text ?? (renaming && long ? L("face.nameLong") : nil)
        Text(wrong ?? (busy ? L("face.saving") : edit.done != nil ? L("cset.saved") : L(can ? "cset.accountNote" : "cset.accountPhone")))
            .font(.system(size: 12)).foregroundStyle(wrong != nil ? Color.csRedText : edit.done != nil ? Color.csOkFg : Color.csSecondary)
            .fixedSize(horizontal: false, vertical: true).padding(.horizontal, 16)
    }

    @ViewBuilder private var choices: some View {
        Button(L(CloneFace.shared.image == nil ? "face.choose" : "face.other")) { take(FacePick.ask()) }
        if CloneFace.shared.image != nil { Button(L("face.none"), role: .destructive) { put(nil) } }
    }
    /// Seen without pointing at the picture. None yet: straight to the files.
    @ViewBuilder private var change: some View {
        if CloneFace.shared.image == nil {
            Button(L("face.choose")) { take(FacePick.ask()) }
                .buttonStyle(PillStyle(kind: .gray, height: 30, font: 13)).fixedSize().disabled(busy)
        } else {
            Menu { choices } label: { Text(L("face.change")) }
                .menuStyle(.button).buttonStyle(PillStyle(kind: .gray, height: 30, font: 13)).menuIndicator(.hidden).fixedSize().disabled(busy)
        }
    }
    /// The whole picture is a button too; a click on it asks what to do with it.
    @ViewBuilder private func picture(_ who: String, can: Bool) -> some View {
        let face = CloneFaceView(owner: who, look: CloneLook(color: 1), shadow: false).frame(width: 56, height: 56)
        if can {
            Menu { choices } label: {
                face.overlay(Circle().fill(Color.black.opacity(hover ? 0.08 : 0))).overlay(Circle().strokeBorder(Color.csOrange, lineWidth: over ? 3 : 0).padding(-4)).contentShape(Circle())
            }
            .menuStyle(.button).buttonStyle(.plain).menuIndicator(.hidden).fixedSize().disabled(busy)
            .onHover { hover = $0 }
            .help(L("face.change")).accessibilityLabel(L("face.change"))
            .dropDestination(for: URL.self) { u, _ in take(u.first); return !u.isEmpty } isTargeted: { over = $0 }
        } else { face }
    }

    private func save() {
        guard !words.isEmpty, !long else { return }
        renaming = false
        guard words != store.clone.profile["name"].string else { return }
        edit.set("name", ["name": words], shown: words, type: "profile.set") { r in
            if !r.ok { edit.problem = ("name", CloneFace.said(r)) }
        }
    }
    private func take(_ u: URL?) {
        guard let u else { return }
        Task {
            switch await FacePick.choose(u) {
            case .cancel: return
            case .bad: edit.problem = ("face", L("face.bad"))
            case .jpeg(let d): put(d)
            }
        }
    }
    /// Seen at once; back to what it was when it could not be kept.
    private func put(_ d: Data?) {
        let face = CloneFace.shared, was = face.image
        edit.problem = nil
        busy = true
        face.image = d.flatMap(NSImage.init(data:))
        Task {
            let wrong = await face.put(d, edit.flow)
            busy = false
            if let wrong {
                face.image = was
                edit.problem = ("face", wrong)
            } else { edit.say("face") }
        }
    }
}

/// The page and the lists it opens: `clone-settings`, `clone-settings:people`, …
struct CloneSettingsPage: View {
    let store: StateStore
    let route: MainRoute
    @State private var edit: CloneEdit
    @State private var shelf: CloneShelf
    @State private var sure: CloneSure?

    static let name = "clone-settings"
    static func go(_ route: MainRoute, _ to: String = "") { withAnimation(Motion.move) { route.go(to.isEmpty ? name : name + ":" + to) } }

    init(store: StateStore, route: MainRoute) {
        self.store = store
        self.route = route
        let e = CloneEdit(store)
        _edit = State(initialValue: e)
        _shelf = State(initialValue: CloneShelf(e.flow, type: "clone.settings.set"))
    }

    private var sub: [String] { route.page.split(separator: ":").dropFirst().map(String.init) }
    /// The service can't be reached: nothing here is changed until it can.
    private var offline: Bool { store.computer.relay?.up == false }

    var body: some View {
        let s = CloneState(store), c = CloneSettings(store)
        Group {
            switch sub.first {
            case "people": page(L("cset.people"), ClonePeopleList(c: c, edit: edit, sure: $sure) { Self.go(route, "person:" + $0) })
            case "person":
                let p = c.people.first { $0.id == sub.dropFirst().first }
                page(p?.name ?? L("cset.people"), back: "people", ClonePersonPage(p: p, edit: edit, elsewhere: s.elsewhere ? c.homeName.map { L("cset.elsewhereOne %@", $0) } ?? L("cset.err.notHome") : nil, sure: $sure, gone: { Self.go(route, "people") }, talk: { route.openPerson($0) }).disabled(offline).opacity(offline ? 0.5 : 1))
            case "rules": page(L("cset.rules"), CloneRulesList(rules: c.rules ?? [], edit: edit, sure: $sure).disabled(offline).opacity(offline ? 0.5 : 1))
            case "quiz": page(L("cset.quizTitle"), CloneQuizList(c: c, edit: edit, teach: { await CloneDoor.open(store, route, "more") }).disabled(offline).opacity(offline ? 0.5 : 1))
            case "pages": page(L("cset.pagesTitle"), ClonePagesList(c: c, edit: edit, offline: offline, sure: $sure))
            case "learned": page(L("cset.learned"), CloneLearnedList(c: c, edit: edit, sure: $sure).disabled(offline).opacity(offline ? 0.5 : 1))
            case "tell": page(L("cset.tell"), CloneTellPage(c: c, owner: s.owner, edit: edit, on: s.online, offline: offline))
            case "log": page(L("cset.log"), CloneLogList(store: store))
            default: page(L("clone.yours"), back: nil, CloneSettingsGroups(store: store, route: route, s: s, c: c, edit: edit, shelf: shelf, offline: offline, sure: $sure))
            }
        }
        // Over the rail too: the page stands 10 from the window's edges, 88 of rail and 10 more at its left.
        .overlay { if let sure { confirm(sure).padding(.leading, -108).padding([.top, .trailing, .bottom], -10).transition(.opacity) } }
        .animation(Motion.move, value: sure)
        .onAppear { CloneFace.shared.load(store); pose(s) }
        // Gone to sleep (waking it all over again was asked for): its settings are not there.
        // Asked for here, the confirmation leads on to the waking itself.
        .onChange(of: s.awake || s.elsewhere) { _, up in if !up, sure != .again, route.page.hasPrefix(Self.name) { route.go("settings") } }
    }

    private func page<C: View>(_ title: String, back: String? = "", _ content: C) -> some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 10) {
                PageBar(title: title, key: sure == nil) { if let back { Self.go(route, back) } else { withAnimation(Motion.move) { route.go("settings") } } }
                if offline {
                    Label(L("cset.offline"), systemImage: "wifi.slash").font(.system(size: 13, weight: .semibold)).foregroundStyle(Color.csRedText)
                        .fixedSize(horizontal: false, vertical: true).padding(.horizontal, 8)
                }
                content
            }
            .padding(.bottom, 24)
        }
        .scrollIndicators(.automatic)
    }

    @ViewBuilder private func confirm(_ w: CloneSure) -> some View {
        switch w {
        case .again: CloneAgainConfirm(store: store, route: route) { sure = nil }
        case .pro:
            CloneConfirm(title: L("clone.proSure"), message: L("clone.proSureNote"), yes: L("clone.proOpen"), no: L("clone.thinkAgain"), go: {
                edit.set("pro", ["pro_judgement": true], shown: true)
                sure = nil
            }, close: { sure = nil })
        case .delete(let d):
            ConfirmCard(title: d.title, message: d.message, doIt: d.yes, keep: L("clone.thinkAgain"), yes: { sure = nil; d.go() }, no: { sure = nil })
        }
    }

    /// Screenshots: what a tap would have opened.
    private func pose(_ s: CloneState) {
        switch Arg.value("-CouchShipClone") {
        case "again": sure = .again
        case "pro": sure = .pro
        case "done": edit.pose(done: "chitchat")
        case "failed": edit.pose(problem: ("online", L("clone.err.offline")))
        case "notTaken": shelf.pose(problem: [L("clone.filesNot %lld", 2), L("clone.fileNot %@ %@", "main", L("clone.err.project")), L("clone.fileNot %@ %@", ".env", L("clone.err.secretFile"))].joined(separator: "\n"))
        case "page": shelf.pose(reading: ["https://example.com/price"])
        case "pageFailed": shelf.pose(problem: L("clone.err.noPage"))
        default: break
        }
    }
}

/// Asked once more before it is done.
enum CloneSure: Equatable {
    struct Delete: Equatable {
        let title: String
        let message: String
        let yes: String
        let go: @MainActor () -> Void
        static func == (a: Delete, b: Delete) -> Bool { a.title == b.title && a.message == b.message }
    }
    case again, pro, delete(Delete)
}

// ------------------------------------------------------------------ what its rows are made of

struct CloneLineSplit: View {
    var body: some View { Rectangle().fill(Color.csLine).frame(height: 1).padding(.leading, 16) }
}

/// A group: its name over a white card, rows split by thin lines.
struct CloneGroup<Content: View>: View {
    var title: String = ""
    @ViewBuilder let content: () -> Content
    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            if !title.isEmpty {
                Text(title).font(.system(size: 12, weight: .semibold)).foregroundStyle(Color.csSecondary)
                    .padding(.leading, 8).padding(.top, 6).accessibilityAddTraits(.isHeader)
            }
            VStack(alignment: .leading, spacing: 0) { content() }
                .frame(maxWidth: .infinity, alignment: .leading)
                .cardBox()
                .clipShape(RoundedRectangle(cornerRadius: 20, style: .continuous))
        }
    }
}

/// “Saved”, or why not, under what was changed.
struct CloneSaid: View {
    let edit: CloneEdit
    let key: String
    var body: some View {
        if edit.problem?.at == key, let t = edit.problem?.text {
            Text(t).font(.system(size: 13, weight: .semibold)).foregroundStyle(Color.csRedText).fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, alignment: .leading).padding(.horizontal, 16).padding(.top, -4).padding(.bottom, 12).transition(.opacity)
        } else if edit.done == key {
            Text(L("cset.saved")).font(.system(size: 13, weight: .semibold)).foregroundStyle(Color.csOkFg)
                .frame(maxWidth: .infinity, alignment: .leading).padding(.horizontal, 16).padding(.top, -4).padding(.bottom, 12).transition(.opacity)
        }
    }
}

/// A switch that counts at once.
struct CloneSwitch: View {
    let edit: CloneEdit
    let key: String
    let title: String
    var note: String? = nil
    let now: Bool
    let what: (Bool) -> [String: Any]
    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            SwitchRow(title: title, note: note, on: edit.on(key, now)) { v in edit.set(key, what(v), shown: v) }
            CloneSaid(edit: edit, key: key)
        }
    }
}

/// A number picked from the system's menu; nil is “No limit”.
struct CloneCount: View {
    let edit: CloneEdit
    let key: String
    let title: String
    var note: String? = nil
    let now: Int?
    let some: [Int]
    var free = false
    /// `cset.lines %lld`, …
    let unit: String
    private func say(_ n: Int?) -> String { n.map { L(unit, $0) } ?? L("cset.noLimit") }
    var body: some View {
        let n: Int = edit.value(key, now ?? -1), cur = n < 0 ? nil : n
        VStack(alignment: .leading, spacing: 0) {
            SetRow(title: title, note: note) {
                SetMenu(title: title, picked: say(cur), fill: .csInset) {
                    Picker(title, selection: Binding(get: { n }, set: { v in edit.set(key, [key: v < 0 ? NSNull() : v as Any], shown: v) })) {
                        ForEach(CloneSettings.choices(some, now: cur, free: free), id: \.self) { c in Text(say(c)).tag(c ?? -1) }
                    }
                    .pickerStyle(.inline).labelsHidden()
                }
            }
            CloneSaid(edit: edit, key: key)
        }
    }
}

/// A row that opens a page of its own.
struct CloneOpens: View {
    let title: String
    var note: String? = nil
    var at: String = ""
    /// Something new in there.
    var dot = false
    let go: () -> Void
    var body: some View {
        Button(action: go) {
            VStack(alignment: .leading, spacing: 6) {
                HStack(spacing: 8) {
                    Text(title).font(.system(size: 14, weight: .semibold)).foregroundStyle(Color.csText).fixedSize(horizontal: false, vertical: true)
                    Spacer(minLength: 8)
                    if dot { Circle().fill(Color.csOrange).frame(width: 8, height: 8).accessibilityHidden(true) }
                    if !at.isEmpty { Text(at).font(.system(size: 13)).foregroundStyle(Color.csSecondary).fixedSize() }
                    RowChevron()
                }
                if let note { Text(note).font(.system(size: 13)).lineSpacing(1).foregroundStyle(Color.csBody).multilineTextAlignment(.leading).fixedSize(horizontal: false, vertical: true) }
            }
            .padding(.horizontal, 16).padding(.vertical, 12).frame(minHeight: 44)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }
}

/// A box to write in on this page: it grows with the words, never scrolls. With `send`, Return hands it over.
struct CloneBox: View {
    @Binding var text: String
    let label: String
    var hint = ""
    var least: CGFloat = 20
    var most: Int?
    var focused: FocusState<Bool>.Binding
    var send: (() -> Void)?
    var escape: () -> Void = {}
    var body: some View {
        ZStack(alignment: .topLeading) {
            if text.isEmpty, !hint.isEmpty {
                Text(hint).font(.system(size: 14)).lineSpacing(3).foregroundStyle(Color.csFaint).padding(.leading, 5)
                    .fixedSize(horizontal: false, vertical: true).allowsHitTesting(false).accessibilityHidden(true)
            }
            TextEditor(text: $text)
                .font(.system(size: 14)).lineSpacing(3).scrollContentBackground(.hidden).scrollDisabled(true)
                .frame(minHeight: least, alignment: .top).fixedSize(horizontal: false, vertical: true)
                .focused(focused).accessibilityLabel(label)
                .onChange(of: text) { _, t in if let most, !CloneText.fits(t, most) { text = CloneText.cut(t, most) } }
                .onKeyPress(.return, phases: .down) { p in
                    guard let send, ReturnKey.sends(p) else { return .ignored }
                    send()
                    return .handled
                }
                .onKeyPress(.escape) { escape(); return .handled }
        }
        .padding(.horizontal, 10).padding(.vertical, 10)
        .background(RoundedRectangle(cornerRadius: Corner.button, style: .continuous).fill(Color.csInset))
        .overlay(RoundedRectangle(cornerRadius: Corner.button, style: .continuous).strokeBorder(focused.wrappedValue ? Color.csOrange : .clear, lineWidth: 1.5).allowsHitTesting(false))
        .contentShape(Rectangle())
        .onTapGesture { focused.wrappedValue = true }
    }
}

/// Asked once more right where it stands, before something goes.
struct CloneAskHere: View {
    let ask: String
    let note: String
    var yes = L("cset.delete")
    let go: () -> Void
    let no: () -> Void
    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(ask).font(.system(size: 14, weight: .semibold))
            Text(note).font(.system(size: 13)).lineSpacing(1).foregroundStyle(Color.csBody)
            HStack(spacing: 8) {
                Button(yes, action: go).buttonStyle(PillStyle(kind: .danger, height: 32, font: 13)).fixedSize()
                Button(L("clone.thinkAgain"), action: no).buttonStyle(PillStyle(kind: .gray, height: 32, font: 13)).fixedSize()
            }
        }
        .fixedSize(horizontal: false, vertical: true).frame(maxWidth: .infinity, alignment: .leading)
        .transition(Motion.appear)
    }
}

/// A sentence with “Change” at its right, a box where it stood once that is tapped.
struct CloneSentence: View {
    let text: String
    var changed = false
    var others: [String] = []
    var hint = ""
    var button = L("clone.change")
    /// What the box starts with, when that is not the sentence.
    var draft: String?
    /// Screenshots: open from the start.
    var opened = false
    var most: Int?
    /// Left empty the sentence itself goes: asked first.
    var asksEmpty = false
    let keep: (String) -> Void
    @State private var sure = false
    @State private var open = false
    @State private var words = ""
    @FocusState private var writing: Bool

    var body: some View {
        Group {
            if sure {
                CloneAskHere(ask: L("cset.lineQ"), note: L("cset.lineQNote %@", CloneSettings.bare(draft ?? text)), go: {
                    sure = false
                    keep("")
                    shut()
                }, no: { withAnimation(Motion.move) { sure = false } })
            } else if open {
                VStack(alignment: .leading, spacing: 10) {
                    CloneBox(text: $words, label: button, hint: hint, most: most, focused: $writing, send: save, escape: shut)
                    if !others.isEmpty { FlowLayout(spacing: 8) { ForEach(others, id: \.self) { o in Button(o) { words = o; save() }.buttonStyle(PillStyle(kind: .gray, height: 32, font: 13, hPad: 12)).fixedSize() } } }
                    HStack(spacing: 8) {
                        Button(L("clone.ok"), action: save).buttonStyle(PillStyle(kind: .soft, height: 32, font: 13)).fixedSize()
                        Button(L("clone.leaveIt"), action: shut).buttonStyle(PillStyle(kind: .gray, height: 32, font: 13)).fixedSize()
                    }
                }
                .transition(Motion.appear)
            } else {
                HStack(alignment: .firstTextBaseline, spacing: 12) {
                    Text(text).font(.system(size: 14)).lineSpacing(3).fixedSize(horizontal: false, vertical: true).textSelection(.enabled)
                    Spacer(minLength: 0)
                    Button { start() } label: {
                        Text(changed ? L("clone.changed") : button).font(.system(size: 13)).foregroundStyle(Color.csSecondary).fixedSize()
                            .padding(.vertical, 3).padding(.leading, 10).contentShape(Rectangle())
                    }
                    .buttonStyle(.plain).accessibilityLabel(button + ", " + text)
                }
            }
        }
        .padding(.horizontal, 16).padding(.vertical, 11)
        .onAppear {
            guard opened else { return }
            start()
            if Arg.value("-CouchShipClone") == "emptied" { sure = true }
        }
    }

    private func start() {
        words = draft ?? text
        withAnimation(Motion.move) { open = true }
        DispatchQueue.main.async { writing = true }
    }
    private func shut() {
        writing = false
        withAnimation(Motion.move) { open = false }
    }
    private func save() {
        let w = words.trimmingCharacters(in: .whitespacesAndNewlines)
        if w.isEmpty, asksEmpty { return withAnimation(Motion.move) { sure = true } }
        if w != (draft ?? text) { keep(w) }
        shut()
    }
}

// ------------------------------------------------------------------ the page

struct CloneSettingsGroups: View {
    let store: StateStore
    let route: MainRoute
    let s: CloneState
    let c: CloneSettings
    let edit: CloneEdit
    let shelf: CloneShelf
    let offline: Bool
    @Binding var sure: CloneSure?
    /// Being opened: the try, a few more questions.
    @State private var opening: String?
    @State private var copied = false
    @State private var name = ""
    /// Kinds of work of his own turned off here: still there to be turned on again until the page is left.
    @State private var dropped: [String] = []
    @State private var listing = false
    @State private var linking = false
    @State private var over = false
    @FocusState private var naming: Bool
    private let share = ShareSpot()

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            if !notSent.isEmpty, !s.elsewhere {
                Text(L("cset.notSent %@", CloneWords.list(notSent))).font(.system(size: 13, weight: .semibold)).foregroundStyle(Color.csRedText).fixedSize(horizontal: false, vertical: true).padding(.horizontal, 8)
            }
            online
            if s.elsewhere {
                // Its things are on the computer it lives on: nothing of them is here to be clicked.
                Text(Self.elsewhere(c)).font(.system(size: 13)).lineSpacing(2).foregroundStyle(Color.csBody).fixedSize(horizontal: false, vertical: true).padding(.horizontal, 8)
                if !c.people.isEmpty { CloneGroup { people } }
            } else {
                Group {
                    // “Make it more like you” at the top, “Who can talk to it” moved below online, how many sentences a day in a block of its own, “How much it talks”
                    better
                    who
                    about
                    talk
                    does
                    money
                    files
                    skills
                    howMuch
                }
                .disabled(offline).opacity(offline ? 0.5 : 1)
                records
            }
            again.disabled(offline).opacity(offline ? 0.5 : 1)
        }
        .onAppear {
            name = s.name
            if Arg.value("-CouchShipClone") == "prices" { listing = true }
            if Arg.value("-CouchShipClone") == "page" { linking = true }
        }
        .onChange(of: s.files) { _, f in shelf.settle(f) }
        .onChange(of: s.name) { _, n in if !naming { name = n } }
        .onChange(of: naming) { _, on in if !on { keepName() } }
    }

    /// Where it lives, and that its settings are changed there.
    static func elsewhere(_ c: CloneSettings) -> String { c.homeName.map { L("cset.elsewhere %@", $0) } ?? L("cset.elsewhereUnnamed") }

    /// What the service would not take, by the names on this page; the line about him says it itself.
    private var notSent: [String] {
        let names = ["name": "cset.name", "can_help": "cset.does", "approval_required": "cset.approval", "visitor_daily_limit": "cset.eachSays", "total_daily_limit": "cset.allSay",
                     "build_per_visitor": "cset.perVisitor", "build_daily_limit": "cset.perDay", "builds_enabled_kinds": "cset.skills", "accept_files": "cset.accept"]
        return c.notSent.compactMap { names[$0].map { L($0) } }
    }

    // 3.1 ---------------------------------------------------------------- on or off, the address, the card

    private var online: some View {
        let up = edit.on("online", s.online)
        return CloneGroup {
            HStack(spacing: 12) {
                CloneFaceView(owner: s.owner, look: CloneLook(color: 1), shadow: false).frame(width: 40, height: 40)
                    .overlay(alignment: .bottomTrailing) { if up { Circle().fill(Color.csGreen).frame(width: 11, height: 11).overlay(Circle().strokeBorder(Color.csCard, lineWidth: 2)) } }
                Text(L(up ? "clone.online" : "clone.offline")).font(.system(size: 15, weight: .semibold))
                Spacer(minLength: 8)
                // Only the computer it lives on (or the phone) turns it.
                if !s.elsewhere {
                    Toggle(L("clone.online"), isOn: Binding(get: { up }, set: { v in edit.set("online", ["online": v], shown: v, type: "clone.online.set") }))
                        .labelsHidden().toggleStyle(.switch).tint(Color.csGreen)
                }
            }
            .padding(.horizontal, 16).padding(.top, 12).padding(.bottom, 6)
            Text(L("cset.onlineNote")).font(.system(size: 13)).lineSpacing(1).foregroundStyle(Color.csBody).fixedSize(horizontal: false, vertical: true)
                .padding(.horizontal, 16).padding(.bottom, 12)
            CloneSaid(edit: edit, key: "online")
            if let a = c.address {
                CloneLineSplit()
                SetRow(title: L("cset.address"), note: L("cset.addressNote")) {
                    Text(verbatim: a).font(.system(size: 13)).foregroundStyle(Color.csSecondary).textSelection(.enabled).fixedSize()
                    Button(L(copied ? "clone.copied" : "cset.copy")) { copy(a) }.buttonStyle(PillStyle(kind: .gray, height: 32, font: 13)).fixedSize()
                }
                if !s.elsewhere {
                    CloneLineSplit()
                    liner
                }
                CloneLineSplit()
                SetRow(title: L("cset.poster")) {
                    Button(L("clone.save")) { save(a) }.buttonStyle(PillStyle(kind: .gray, height: 32, font: 13)).fixedSize()
                    Button(L("clone.share")) { shareIt(a) }.buttonStyle(PillStyle(kind: .gray, height: 32, font: 13)).fixedSize().background(share)
                }
                CloneSaid(edit: edit, key: "poster")
            }
        }
        .disabled(offline).opacity(offline ? 0.5 : 1)
    }

    /// “One-line intro”: his own, or the one proposed, taken with a click.
    private var liner: some View {
        let now: String = edit.value("one_liner", c.oneLiner)
        return VStack(alignment: .leading, spacing: 0) {
            VStack(alignment: .leading, spacing: 4) {
                Text(L("cset.liner")).font(.system(size: 14, weight: .semibold)).foregroundStyle(Color.csText)
                Text(L("cset.linerNote")).font(.system(size: 13)).lineSpacing(1).foregroundStyle(Color.csBody).fixedSize(horizontal: false, vertical: true)
            }
            .padding(.horizontal, 16).padding(.top, 12)
            CloneSentence(text: now.isEmpty ? L("cset.linerNone") : now, hint: L("cset.linerHint"), button: L(now.isEmpty ? "cset.write" : "clone.change"), draft: now, most: CloneSettings.oneLinerMost) { t in
                let t = CloneText.oneLine(t)
                edit.set("one_liner", ["one_liner": t], shown: t)
            }
            if now.isEmpty, let i = c.idea {
                HStack(alignment: .firstTextBaseline, spacing: 12) {
                    Text(L("cset.linerIdea %@", i)).font(.system(size: 13)).lineSpacing(2).foregroundStyle(Color.csSecondary).fixedSize(horizontal: false, vertical: true).frame(maxWidth: .infinity, alignment: .leading)
                    Button(L("cset.linerUse")) { edit.set("one_liner", ["one_liner": i], shown: i) }.buttonStyle(PillStyle(kind: .soft, height: 30, font: 13)).fixedSize()
                }
                .padding(.horizontal, 16).padding(.bottom, 12)
            }
            if c.notSent.contains("one_liner"), edit.problem?.at != "one_liner", edit.done != "one_liner" {
                Text(L("cset.linerNot")).font(.system(size: 13, weight: .semibold)).foregroundStyle(Color.csRedText).fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: .infinity, alignment: .leading).padding(.horizontal, 16).padding(.bottom, 12)
            }
            CloneSaid(edit: edit, key: "one_liner")
        }
    }

    private func copy(_ a: String) {
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(a, forType: .string)
        copied = true
        Task {
            try? await Task.sleep(for: .seconds(2))
            copied = false
        }
    }
    private var posterFile: String { L("clone.posterFile %@", s.owner.replacingOccurrences(of: "/", with: "-")) + ".png" }
    private func save(_ a: String) {
        guard let png = ClonePoster.png(name: s.owner, url: "https://" + a) else { return }
        let o = NSSavePanel()
        o.nameFieldStringValue = posterFile
        o.allowedContentTypes = [.png]
        o.directoryURL = FileManager.default.urls(for: .downloadsDirectory, in: .userDomainMask).first
        guard o.runModal() == .OK, let u = o.url else { return }
        do { try png.write(to: u) } catch { withAnimation(Motion.move) { edit.problem = ("poster", L("clone.saveFailed %@", error.localizedDescription)) } }
    }
    private func shareIt(_ a: String) {
        guard let png = ClonePoster.png(name: s.owner, url: "https://" + a), let v = share.view else { return }
        let u = FileManager.default.temporaryDirectory.appendingPathComponent(posterFile)
        guard (try? png.write(to: u)) != nil else { return }
        NSSharingServicePicker(items: [u, URL(string: "https://" + a) as Any? ?? a]).show(relativeTo: v.bounds, of: v, preferredEdge: .minY)
    }

    // 3.2 ---------------------------------------------------------------- “This is you, as I know you”

    private var about: some View {
        CloneGroup(title: L("clone.about")) {
            if let a = s.about {
                part(L("clone.partDaily"), a.daily, first: true)
                part(L("clone.partVoice"), a.voice)
                if let w = a.work {
                    part(L("clone.partWork"), w.lines)
                    if !w.lines.isEmpty { CloneLineSplit() }
                    // Whom it receives; what it does and what it costs have their own groups below.
                    if let x = w.sets.first(where: { $0.field == "serves" }) {
                        CloneSentence(text: x.text, hint: L("clone.wordsHint"), draft: CloneWords.list(x.words)) { t in edit.set("serves", ["serves": CloneAboutScreen.split(t)]) }
                        CloneSaid(edit: edit, key: "serves")
                    }
                }
            }
            VStack(alignment: .leading, spacing: 8) {
                opens("more", L("cset.more"))
                if edit.problem?.at == "open", let t = edit.problem?.text { Text(t).font(.system(size: 13, weight: .semibold)).foregroundStyle(Color.csRedText).fixedSize(horizontal: false, vertical: true) }
            }
            .padding(.horizontal, 16).padding(.vertical, 12)
            CloneLineSplit()
            CloneSwitch(edit: edit, key: "hide_gender", title: L("clone.quietGender"), now: s.hideGender) { ["hide_gender": $0] }
            CloneLineSplit()
            CloneSwitch(edit: edit, key: "hide_age", title: L("clone.quietAge"), now: s.hideAge) { ["hide_age": $0] }
            CloneLineSplit()
            called
        }
    }

    @ViewBuilder private func part(_ title: String, _ lines: [CloneLine], first: Bool = false) -> some View {
        if !lines.isEmpty {
            Text(title).font(.system(size: 13, weight: .semibold)).foregroundStyle(Color.csSecondary).padding(.horizontal, 16).padding(.top, first ? 14 : 12).accessibilityAddTraits(.isHeader)
            ForEach(lines) { l in
                let key = "line:" + l.id, shown: String = edit.value(key, l.text)
                // Left empty the sentence goes: gone here at once.
                if !shown.isEmpty {
                    CloneSentence(text: shown, changed: l.edited, others: l.others, opened: ["edit", "emptied"].contains(Arg.value("-CouchShipClone")) && l.id == s.about?.daily.first?.id, asksEmpty: true) { t in
                        edit.set(key, ["about_me": [["section": l.section, "line_id": l.id, "text": t]]], shown: t)
                    }
                    CloneSaid(edit: edit, key: key)
                }
                if l.id != lines.last?.id { CloneLineSplit() }
            }
        }
    }

    private func opens(_ what: String, _ title: String) -> some View {
        Button {
            guard opening == nil else { return }
            opening = what
            edit.problem = nil
            Task {
                let p = await CloneDoor.open(store, route, what)
                opening = nil
                if let p { withAnimation(Motion.move) { edit.problem = ("open", p) } }
            }
        } label: {
            HStack(spacing: 6) {
                if opening == what { Spinner(size: .mini) }
                Text(title)
            }
        }
        .buttonStyle(PillStyle(kind: .soft, height: 34, font: 13.5)).fixedSize()
    }

    private var called: some View {
        VStack(alignment: .leading, spacing: 0) {
            SetRow(title: L("cset.name"), note: L("cset.nameNote %@ %@", s.owner.isEmpty ? L("clone.me") : s.owner, name.isEmpty ? "……" : name)) {
                TextField("", text: $name, prompt: Text(L("cset.nameNone")).foregroundStyle(Color.csFaint))
                    .textFieldStyle(.plain).font(.system(size: 13, weight: .semibold)).focused($naming)
                    .onChange(of: name) { _, n in if n.count > 10 { name = String(n.prefix(10)) } }
                    .onSubmit { naming = false }
                    .onKeyPress(.escape) { name = s.name; naming = false; return .handled }
                    .accessibilityLabel(L("cset.name"))
                    .padding(.horizontal, 12).frame(width: 150, height: 32)
                    .background(RoundedRectangle(cornerRadius: Corner.button, style: .continuous).fill(Color.csInset))
                    .overlay(RoundedRectangle(cornerRadius: Corner.button, style: .continuous).strokeBorder(naming ? Color.csOrange : .clear, lineWidth: 1.5))
            }
            CloneSaid(edit: edit, key: "name")
        }
    }
    private func keepName() {
        let n = name.trimmingCharacters(in: .whitespaces).filter { !"<>\n".contains($0) }
        name = n
        if n != s.name { edit.set("name", ["name": n]) { r in if !r.ok { name = s.name } } }
    }

    // 3.3 ---------------------------------------------------------------- what may be talked about

    private var talk: some View {
        CloneGroup(title: L("cset.talk")) {
            ForEach(s.topics) { t in
                CloneSwitch(edit: edit, key: "topic:" + t.id, title: t.label, now: t.on) { ["topics": [t.id: $0]] }
                CloneLineSplit()
            }
            let never: [String] = edit.value("no_go", s.noGo)
            CloneSentence(text: never.isEmpty ? L("clone.noGo") : L("clone.never %@", CloneWords.list(never)), hint: L("clone.noGoHint"), button: L(never.isEmpty ? "cset.write" : "clone.change"), draft: CloneWords.list(never)) { t in
                let w = CloneAboutScreen.split(t)
                edit.set("no_go", ["no_go": w], shown: w)
            }
            CloneSaid(edit: edit, key: "no_go")
            CloneLineSplit()
            CloneSwitch(edit: edit, key: "chitchat", title: L("cset.chitchat"), note: L("cset.chitchatNote"), now: c.chitchat) { ["chitchat": $0] }
            if c.job != nil {
                CloneLineSplit()
                SwitchRow(title: L("cset.pro"), note: L("cset.proNote"), on: edit.on("pro", c.judges)) { v in
                    // Opening it is said once more; closing it just closes it.
                    if v { sure = .pro } else { edit.set("pro", ["pro_judgement": false], shown: false) }
                }
                CloneSaid(edit: edit, key: "pro")
            }
        }
    }

    // 3.4 ---------------------------------------------------------------- what it does for him

    private var does: some View {
        let own: [String] = edit.value("custom", c.custom)
        let all = c.custom + dropped.filter { !c.custom.contains($0) } + own.filter { !c.custom.contains($0) && !dropped.contains($0) }
        return CloneGroup(title: L("cset.does")) {
            CloneSwitch(edit: edit, key: "do.answer", title: L("cw.does.answer"), note: L("cw.does.answer.sub"), now: c.does["answer"]!) { ["do": ["answer": $0]] }
            CloneLineSplit()
            CloneSwitch(edit: edit, key: "do.send", title: L("cw.does.send_materials"), note: L("cw.does.send_materials.sub"), now: c.does["send_materials"]!) { ["do": ["send_materials": $0]] }
            CloneLineSplit()
            ForEach(all, id: \.self) { w in
                SwitchRow(title: c.customSaid[w] ?? w, note: nil, on: own.contains(w)) { on in
                    if !on, !dropped.contains(w) { dropped.append(w) }
                    let now = on ? own + [w] : own.filter { $0 != w }
                    edit.set("custom", ["do": ["custom": now]], shown: now)
                }
                CloneLineSplit()
            }
            // At most ten, as the core has it.
            if own.count < 10 {
                CloneSentence(text: L("cset.doesMore"), hint: L("cset.doesHint"), button: L("cset.write"), draft: "") { t in
                    guard !t.isEmpty, !own.contains(t) else { return }
                    let now = own + [String(t.prefix(60))]
                    edit.set("custom", ["do": ["custom": now]], shown: now)
                }
            }
            CloneSaid(edit: edit, key: "custom")
            if let r = c.rules {
                CloneLineSplit()
                CloneOpens(title: L("cset.rules"), note: L("cset.rulesNote"), at: r.isEmpty ? "" : L("cset.entries %lld", r.count)) { CloneSettingsPage.go(route, "rules") }
            }
            CloneLineSplit()
            CloneSwitch(edit: edit, key: "do.follow", title: L("cset.follow"), note: L("cset.followNote"), now: c.does["follow_up"]!) { ["do": ["follow_up": $0]] }
            CloneLineSplit()
            CloneOpens(title: L("cset.tell"), at: L("cset.tellGo")) { CloneSettingsPage.go(route, "tell") }
            CloneLineSplit()
            CloneSwitch(edit: edit, key: "do.accept", title: L("cset.accept"), note: L("cset.acceptNote"), now: c.does["accept_files"]!) { ["do": ["accept_files": $0]] }
        }
    }

    // 3.5 ---------------------------------------------------------------- what it costs, what it answers from

    private var money: some View {
        // A list being written is what was picked, though it only counts once it is there.
        let v: String = listing ? "price_list" : edit.value("pricing", s.pricing)
        let names = [("none", "cset.priceNone"), ("price_list", "cset.priceList"), ("each_time", "cset.priceEach")]
        return CloneGroup(title: L("cset.money")) {
            SetRow(title: L("cset.price"), note: L(v == "none" ? "cset.priceNoneNote" : v == "each_time" ? "cset.priceEachNote" : "cset.priceListNote")) {
                SetMenu(title: L("cset.price"), picked: L(names.first { $0.0 == v }?.1 ?? "cset.priceEach"), fill: .csInset) {
                    Picker(L("cset.price"), selection: Binding(get: { v }, set: { n in
                        // A list to go by is needed first.
                        if n == "price_list", c.prices.isEmpty { withAnimation(Motion.move) { listing = true } } else {
                            withAnimation(Motion.move) { listing = false }
                            // It quotes from a list only when that is on too; having a list is asking for it.
                            edit.set("pricing", n == "price_list" ? ["pricing": n, "do": ["quote": true]] : ["pricing": n], shown: n)
                        }
                    })) { ForEach(names, id: \.0) { Text(L($0.1)).tag($0.0) } }
                        .pickerStyle(.inline).labelsHidden()
                }
            }
            CloneSaid(edit: edit, key: "pricing")
            if v == "price_list" || listing {
                CloneLineSplit()
                ClonePrices(now: c.priceText, open: listing || c.prices.isEmpty, edit: edit, close: { withAnimation(Motion.move) { listing = false } })
            }
        }
    }

    private var files: some View {
        CloneGroup(title: L("cset.files")) {
            VStack(alignment: .leading, spacing: 0) {
                CloneFileRows(files: s.files, shelf: shelf) { f in AnyView(CloneFileTopics(f: f, topics: s.topics, edit: edit)) }
                Text(L("cset.filesDrop")).font(.system(size: 13)).foregroundStyle(Color.csSecondary).fixedSize(horizontal: false, vertical: true).padding(.top, 12)
                FlowLayout(spacing: 8) {
                    Button(L("cset.filesAdd")) { CloneFilesPick.ask(shelf) }.buttonStyle(PillStyle(kind: .gray, height: 34, font: 13.5)).fixedSize()
                    if !linking { Button(L("clone.pageAdd")) { withAnimation(Motion.move) { linking = true } }.buttonStyle(PillStyle(kind: .gray, height: 34, font: 13.5)).fixedSize() }
                }
                .padding(.top, 10)
                if linking { ClonePageBox(shelf: shelf) { withAnimation(Motion.move) { linking = false } }.padding(.top, 10).transition(Motion.appear) }
                if let p = shelf.problem { Text(p).font(.system(size: 13, weight: .semibold)).foregroundStyle(Color.csRedText).fixedSize(horizontal: false, vertical: true).padding(.top, 10).transition(.opacity) }
                VStack(alignment: .leading, spacing: 4) {
                    Text(L("clone.filesNote"))
                    // What giving it a file means, said as it is.
                    Text(L("clone.filesHonest"))
                }
                .font(.system(size: 13)).lineSpacing(2).foregroundStyle(Color.csBody).fixedSize(horizontal: false, vertical: true).padding(.top, 12)
            }
            .padding(.horizontal, 16).padding(.bottom, 14).padding(.top, s.files.isEmpty && shelf.reading.isEmpty ? 2 : 4)
            .background(over ? Color.csPicked : .clear)
            .contentShape(Rectangle())
            .modifier(CloneDrop(shelf: shelf, over: $over))
        }
    }

    // 3.6 ---------------------------------------------------------------- what it shows off with

    private var skills: some View {
        CloneGroup(title: L("cset.skills")) {
            if c.builds != "on" {
                Text(L(c.builds == "off" ? "cset.buildsOff" : "cset.buildsShot")).font(.system(size: 13, weight: .semibold)).fixedSize(horizontal: false, vertical: true).padding(.horizontal, 16).padding(.top, 12)
            }
            ForEach([("game", "cset.game"), ("page", "cset.page"), ("intro", "cset.intro")], id: \.0) { k, t in
                CloneSwitch(edit: edit, key: "skill." + k, title: L(t), now: c.skills[k]!) { ["skills": [k: $0]] }
                CloneLineSplit()
            }
            CloneCount(edit: edit, key: "build_per_visitor", title: L("cset.perVisitor"), note: L("cset.perVisitorNote"), now: c.perVisitor, some: [1, 2, 3, 5, 10], unit: "cset.times %lld")
            CloneLineSplit()
            CloneCount(edit: edit, key: "build_daily_limit", title: L("cset.perDay"), note: L("cset.perDayNote"), now: c.perDay, some: [5, 10, 20, 50, 100], unit: "cset.things %lld")
            CloneLineSplit()
            CloneOpens(title: L("cset.pagesTitle"), at: L("cset.things %lld", c.pages.count)) { CloneSettingsPage.go(route, "pages") }
            CloneLineSplit()
            CloneSwitch(edit: edit, key: "skill.quiz", title: L("cset.quiz"), note: L("cset.quizNote"), now: c.skills["quiz"]!) { ["skills": ["quiz": $0]] }
            CloneLineSplit()
            CloneOpens(title: L("cset.quizTitle"), at: L("cset.look"), dot: c.quiz.contains { !$0.seen }) { CloneSettingsPage.go(route, "quiz") }
        }
    }

    // 3.7 ---------------------------------------------------------------- who may come

    private var who: some View {
        CloneGroup(title: L("cset.who")) {
            CloneSwitch(edit: edit, key: "approval_required", title: L("cset.approval"), note: L("cset.approvalNote"), now: c.approval) { ["approval_required": $0] }
        }
    }

    /// “Make it more like you”: a few more questions in the waking window, then it stops.
    private var better: some View {
        CloneGroup(title: L("cset.better")) {
            CloneOpens(title: L("cset.betterRow"), note: L("cset.betterNote")) { Task { _ = await CloneDoor.open(store, route, "more") } }
        }
    }

    /// “How much it talks”: how many sentences a day, and who is blocked.
    private var howMuch: some View {
        CloneGroup(title: L("cset.howMuch")) {
            CloneCount(edit: edit, key: "visitor_daily_limit", title: L("cset.eachSays"), now: c.visitorLimit, some: [20, 50, 100, 200], free: true, unit: "cset.lines %lld")
            CloneLineSplit()
            CloneCount(edit: edit, key: "total_daily_limit", title: L("cset.allSay"), note: L("cset.limitNote"), now: c.totalLimit, some: [200, 500, 1000, 2000], free: true, unit: "cset.lines %lld")
            CloneLineSplit()
            Text(L("cset.blocked")).font(.system(size: 13)).foregroundStyle(Color.csSecondary).fixedSize(horizontal: false, vertical: true).padding(.horizontal, 16).padding(.vertical, 12)
        }
    }

    // 3.8 ---------------------------------------------------------------- what it keeps

    private var people: some View {
        CloneOpens(title: L("cset.people"), note: L("cset.peopleNote"), at: c.people.isEmpty ? "" : L("cset.persons %lld", c.people.count)) { CloneSettingsPage.go(route, "people") }
    }

    private var records: some View {
        CloneGroup(title: L("cset.records")) {
            people
            if !c.learned.isEmpty {
                CloneLineSplit()
                CloneOpens(title: L("cset.learned"), note: L("cset.learnedNote"), at: L("cset.entries %lld", c.learned.count)) { CloneSettingsPage.go(route, "learned") }
            }
            CloneLineSplit()
            CloneOpens(title: L("cset.log")) { CloneSettingsPage.go(route, "log") }
        }
    }

    private var again: some View {
        CloneGroup {
            SetRow(title: L("cset.again"), note: L("clone.againNote")) {
                Button(L("cset.again")) { sure = .again }.buttonStyle(PillStyle(kind: .gray, height: 32, font: 13)).fixedSize()
            }
        }
        .padding(.top, 6)
    }
}

/// The price list: as it is, or a box with it to write in.
private struct ClonePrices: View {
    let now: String
    let open: Bool
    let edit: CloneEdit
    let close: () -> Void
    @State private var text = ""
    @State private var writing = false
    @FocusState private var on: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            if writing || open {
                CloneBox(text: $text, label: L("cset.priceList"), hint: L("cset.priceHint"), least: 60, most: 4000, focused: $on, escape: shut)
                HStack(spacing: 8) {
                    Button(L("clone.ok"), action: save).buttonStyle(PillStyle(kind: blank ? .disabled : .soft, height: 32, font: 13)).fixedSize().disabled(blank)
                    Button(L("clone.priceChoose")) { pick() }.buttonStyle(PillStyle(kind: .gray, height: 32, font: 13)).fixedSize()
                    if !now.isEmpty || open { Button(L("clone.leaveIt"), action: shut).buttonStyle(PillStyle(kind: .gray, height: 32, font: 13)).fixedSize() }
                }
            } else {
                HStack(alignment: .top, spacing: 12) {
                    Text(now).font(.system(size: 14)).lineSpacing(5).fixedSize(horizontal: false, vertical: true).textSelection(.enabled).frame(maxWidth: .infinity, alignment: .leading)
                    Button { start() } label: { Text(L("clone.change")).font(.system(size: 13)).foregroundStyle(Color.csSecondary).padding(.leading, 10).contentShape(Rectangle()) }
                        .buttonStyle(.plain).fixedSize().accessibilityLabel(L("clone.change") + ", " + L("cset.priceList"))
                }
            }
            Text(L("cset.priceCount")).font(.system(size: 13)).lineSpacing(1).foregroundStyle(Color.csBody).fixedSize(horizontal: false, vertical: true)
            if let p = edit.problem, p.at == "prices" { Text(p.text).font(.system(size: 13, weight: .semibold)).foregroundStyle(Color.csRedText).fixedSize(horizontal: false, vertical: true) }
            else if edit.done == "prices" { Text(L("cset.saved")).font(.system(size: 13, weight: .semibold)).foregroundStyle(Color.csOkFg) }
        }
        .padding(.horizontal, 16).padding(.vertical, 12)
        .onAppear { text = now }
    }

    private var blank: Bool { text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
    private func start() {
        text = now
        withAnimation(Motion.move) { writing = true }
        DispatchQueue.main.async { on = true }
    }
    private func shut() {
        on = false
        withAnimation(Motion.move) { writing = false }
        close()
    }
    private func save() {
        edit.set("prices", ["pricing": "price_list", "prices": text, "do": ["quote": true]]) { r in if r.ok { shut() } }
    }
    /// A file's words go in the box, to be looked over first.
    private func pick() {
        let o = NSOpenPanel()
        o.allowedContentTypes = [.pdf, .plainText, .commaSeparatedText, .rtf]
        guard o.runModal() == .OK, let u = o.url else { return }
        Task {
            let t = ClonePDF.isOne(u) ? await ClonePDF.words(u) : await Self.words(u)
            if let t { text = String(t.prefix(4000)) } else { edit.problem = ("prices", L("clone.err.notReadable")) }
        }
    }
    private static func words(_ u: URL) async -> String? {
        await Task.detached {
            let rich = u.pathExtension.lowercased() == "rtf"
            let t = rich ? (try? NSAttributedString(url: u, options: [.documentType: NSAttributedString.DocumentType.rtf], documentAttributes: nil).string) : (try? String(contentsOf: u, encoding: .utf8))
            return t.flatMap { $0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? nil : $0 }
        }.value
    }
}

/// What a file is about: asked under it when it was given after the waking, for what is in it is only answered from when
/// that kind may be talked about.
struct CloneFileTopics: View {
    let f: CloneFile
    let topics: [CloneTopic]
    let edit: CloneEdit
    @State private var open = false
    @State private var picked: Set<String> = []
    @State private var own = ""
    private var key: String { "file:" + f.path }
    private var ready: Bool { !picked.isEmpty || !own.trimmingCharacters(in: .whitespaces).isEmpty }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            if f.asks || open {
                VStack(alignment: .leading, spacing: 3) {
                    Text(L("cset.fileAbout")).font(.system(size: 13, weight: .semibold))
                    Text(L("cset.fileAboutNote")).font(.system(size: 12)).foregroundStyle(Color.csSecondary)
                }
                .fixedSize(horizontal: false, vertical: true)
                FlowLayout(spacing: 8) {
                    ForEach(topics) { t in
                        let on = picked.contains(t.id)
                        Button { if on { picked.remove(t.id) } else { picked.insert(t.id) } } label: {
                            HStack(spacing: 6) {
                                CloneMark(on: on, square: true, size: 16)
                                Text(t.label).font(.system(size: 13))
                            }
                            .padding(.horizontal, 11).frame(height: 30)
                            .background(RoundedRectangle(cornerRadius: Corner.button, style: .continuous).fill(Color.csInset))
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain).fixedSize().accessibilityLabel(t.label).accessibilityAddTraits(on ? .isSelected : [])
                    }
                }
                HStack(spacing: 8) {
                    TextField("", text: $own, prompt: Text(L("cset.fileOwn")).foregroundStyle(Color.csFaint))
                        .textFieldStyle(.plain).font(.system(size: 13)).onSubmit(save)
                        .onChange(of: own) { _, t in if t.count > 20 { own = String(t.prefix(20)) } }
                        .accessibilityLabel(L("cset.fileOwn"))
                        .padding(.horizontal, 12).frame(height: 32).frame(maxWidth: 220)
                        .background(RoundedRectangle(cornerRadius: Corner.button, style: .continuous).fill(Color.csInset))
                    Button(L("clone.ok"), action: save).buttonStyle(PillStyle(kind: ready ? .soft : .disabled, height: 32, font: 13)).fixedSize().disabled(!ready)
                }
            } else if !f.topics.isEmpty {
                HStack(spacing: 8) {
                    Text(L("cset.fileIs %@", CloneWords.list(f.topics.compactMap { id in topics.first { $0.id == id }?.label }))).font(.system(size: 12)).foregroundStyle(Color.csSecondary).fixedSize(horizontal: false, vertical: true)
                    Button(L("clone.change")) { picked = Set(f.topics); withAnimation(Motion.move) { open = true } }.buttonStyle(.plain).font(.system(size: 12, weight: .semibold)).foregroundStyle(Color.csText).fixedSize()
                        .accessibilityLabel(L("clone.change") + ", " + f.name)
                }
            }
            if edit.problem?.at == key, let t = edit.problem?.text { Text(t).font(.system(size: 13, weight: .semibold)).foregroundStyle(Color.csRedText).fixedSize(horizontal: false, vertical: true) }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.bottom, f.asks || open || !f.topics.isEmpty ? 12 : 0)
    }

    private func save() {
        guard ready else { return }
        var a: [String: Any] = ["path": f.path, "topics": topics.map(\.id).filter(picked.contains)]
        let o = own.trimmingCharacters(in: .whitespaces)
        if !o.isEmpty { a["add"] = o }
        edit.set(key, a, type: "clone.materials.topics") { r in if r.ok { own = ""; withAnimation(Motion.move) { open = false } } }
    }
}
