import AppKit
import SwiftUI

// Someone hands me a matter, the taking side: the extra parts and the buttons at the bottom of the matter's page.
// Four buttons, two a row: "Accept" solid orange, "Discuss" light orange, "Ignore" and "Decline" the faintest. What pops up from the bottom on the phone
// (whether to say something on declining, the word itself, more changes, switching project) expands in place above the buttons here. A click hands it to this computer: `people.ask.act` (accept, decline,
// ignore, stop, mark read) and `people.ask.run` (discuss, draft a reply, deliver, go fix, go check, where to start, carry on; the same set as the phone's `ask.run`).

/// Where I picked to start it: shared by the three parts of the page — the middle lists the projects, the bottom
/// starts it. Each part used to keep its own, so the bottom never saw what was picked in the middle: the button was
/// grey with nothing after it, or always started in the first project.
@Observable
final class TakePick {
    /// A project by name.
    private(set) var project: String?
    /// A folder chosen with "Choose a folder…": its whole path.
    private(set) var path: String?

    func choose(project p: String) { (project, path) = (p, nil) }
    func choose(path p: String) { (project, path) = (nil, p) }
    /// Another matter on the page: nothing picked for it yet.
    func clear() { (project, path) = (nil, nil) }

    /// The folder's own name, as the button says it.
    static func folderName(_ path: String) -> String {
        let n = URL(fileURLWithPath: path).lastPathComponent
        return n.isEmpty || n == "/" ? path : n
    }

    /// The project that counts: the one picked, else the first one offered (my clone's guess first). A folder picked is not one.
    func project(offered: [String]) -> String? { path == nil ? project ?? offered.first : nil }

    /// "Start in {project}": what it says and what it sends (`people.ask.run`); nil with nothing picked or offered.
    func startIn(offered: [String]) -> (name: String, args: [String: Any])? {
        if let path { return (Self.folderName(path), ["what": "start_in", "path": path]) }
        guard let p = project(offered: offered) else { return nil }
        return (p, ["what": "start_in", "project": p])
    }
    /// The button's words: "Start in {project}", "Pick a project first" with nothing to start in.
    func startLabel(offered: [String]) -> String {
        guard let s = startIn(offered: offered) else { return L("p.mac.take.pickFirst") }
        return PT("ask.in.startIn", ["project": path == nil ? AskText.short(s.name) ?? s.name : s.name])
    }
}

struct PeopleTake: View {
    enum Part { case top, middle, bottom }
    let store: StateStore
    let m: AskMatter
    let t: AskText
    let tier: String
    let part: Part
    /// The page's one pick, for all three parts.
    let pick: TakePick
    /// Permissions kept for this person; none: never picked, asked with this accept.
    var takeMode: String? = nil
    /// Picked here this time (the row, or "Change" under "Same as last time").
    @State private var modePick: String?
    /// Opened in place over the buttons: `decline`, `declineSay`, `giveup`, `giveupSay`, `more`, `edit`.
    @State private var open: String?
    @State private var words = ""
    @State private var said = ""
    @State private var busy = false
    @State private var problem: String?

    private var name: String { t.nameOf(m.peer) }
    private var v: TakeView { TakeView.of(m, t, tier: tier) }

    var body: some View {
        switch part {
        case .top: if let top = v.top { AskBlock(top: top) }
        case .middle: middle
        case .bottom: bottom
        }
    }

    // ---- what goes between the block and the checklist

    @ViewBuilder private var middle: some View {
        let v = self.v
        if !v.mismatches.isEmpty, m.takeStep == "discuss" || m.takeStep == "discussed" || m.takeStep == "asking" {
            VStack(alignment: .leading, spacing: 8) {
                HStack {
                    Text(PT(m.takeStep == "discussed" ? "ask.in.saidHead" : m.takeStep == "asking" ? "ask.in.askedHead" : "ask.in.differHead", ["n": v.mismatches.count]))
                        .font(.system(size: 14, weight: .semibold))
                    Spacer()
                    Text(PT("ask.in.placesN", ["n": v.mismatches.count])).font(.system(size: 12)).foregroundStyle(Color.csSecondary)
                }
                ForEach(Array(v.mismatches.enumerated()), id: \.offset) { i, x in
                    VStack(alignment: .leading, spacing: 6) {
                        part(PT("ask.in.theirsWrote", ["name": name]), x.theirs, n: v.mismatches.count > 1 ? i + 1 : nil)
                        if let mine = x.mine { part(PT("ask.in.mineSaw"), mine) }
                    }
                    .padding(12).frame(maxWidth: .infinity, alignment: .leading)
                    .background(RoundedRectangle(cornerRadius: 12, style: .continuous).fill(Color.csInset))
                }
            }
            .padding(14).cardBox(radius: 16)
        }
        if let about = v.wordsAbout, about == "discuss" || about == "question", m.takeStep != "discussed" {
            VStack(alignment: .leading, spacing: 8) {
                HStack {
                    Text(PT(about == "question" ? "ask.in.askHeldHead" : "ask.in.draftHead", ["name": name])).font(.system(size: 14, weight: .semibold))
                    Spacer()
                }
                if v.words == nil {
                    HStack(spacing: 6) { ProgressView().controlSize(.small); Text(PT("ask.in.drafting")).font(.system(size: 13)).foregroundStyle(Color.csSecondary) }
                } else {
                    TextField("", text: $words, axis: .vertical).lineLimit(2...10).modifier(ShortField())
                        .onAppear { if words.isEmpty { words = v.words ?? "" } }
                        .onChange(of: v.words) { _, w in words = w ?? "" }
                    Text(PT(about == "question" ? "ask.in.askHeldBody" : "ask.in.draftNote")).font(.system(size: 12)).foregroundStyle(Color.csFaint)
                }
            }
            .padding(14).cardBox(radius: 16)
        }
        if m.takeStep == "wait_project" {
            VStack(alignment: .leading, spacing: 8) {
                Text(PT("ask.in.whereQ")).font(.system(size: 14, weight: .semibold))
                let chosen = pick.project(offered: v.projects)
                ForEach(v.projects.isEmpty ? projects : v.projects, id: \.self) { p in
                    radio(p, on: chosen == p) { pick.choose(project: p) }
                }
                // A folder chosen from "Choose a folder…": a row of its own, picked.
                if let path = pick.path { radio(TakePick.folderName(path), on: true) {}.help(path) }
                // "Choose a folder…" in plain sight, not only at the foot of the menu (with no project
                // offered, two people testing could not find it). Orange when it is the only way on.
                let nothingOffered = v.projects.isEmpty && projects.isEmpty && pick.path == nil
                Button { chooseFolder() } label: {
                    Label(L("p.mac.take.pickFolder"), systemImage: "folder.badge.plus")
                }
                .buttonStyle(PillStyle(kind: nothingOffered ? .primary : .soft, height: 36, font: 14))
                .accessibilityIdentifier("people.take.pickFolder")
                Menu(PT("ask.in.otherProject")) {
                    ForEach(projects, id: \.self) { p in Button(p) { pick.choose(project: p) } }
                    Divider()
                    Button(PT("ask.in.putOff")) { run(["what": "put_off"]) }
                }
                .menuStyle(.borderlessButton).fixedSize().font(.system(size: 13))
                .accessibilityIdentifier("people.take.otherProject")
            }
            .padding(14).cardBox(radius: 16)
        }
    }

    private func radio(_ name: String, on: Bool, tap: @escaping () -> Void) -> some View {
        Button(action: tap) {
            HStack(spacing: 10) {
                Image(systemName: on ? "largecircle.fill.circle" : "circle").foregroundStyle(on ? Color.csOrange : Color.csDotGray)
                Text(name).font(.system(size: 14))
                Spacer()
            }
            .frame(minHeight: 34).contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }

    /// "Choose a folder…": any folder on this computer, a new one made there too; it starts in that folder.
    private func chooseFolder() {
        let panel = NSOpenPanel()
        (panel.canChooseDirectories, panel.canChooseFiles, panel.canCreateDirectories, panel.allowsMultipleSelection) = (true, false, true, false)
        panel.prompt = L("p.mac.take.pickFolderGo")
        panel.message = L("p.mac.take.pickFolderNote")
        panel.begin { r in
            if r == .OK, let url = panel.url { pick.choose(path: url.path) }
        }
    }

    private func part(_ head: String, _ text: String, n: Int? = nil) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text((n.map { "\($0). " } ?? "") + head).font(.system(size: 11)).foregroundStyle(Color.csFaint)
            Text(text).font(.system(size: 13)).fixedSize(horizontal: false, vertical: true).textSelection(.enabled)
        }
    }

    /// This computer's projects (the new task page's own list).
    private var projects: [String] { store.ui.mini.projects.filter(\.exists).map(\.name) }

    // ---- the buttons

    @ViewBuilder private var bottom: some View {
        let v = self.v
        VStack(alignment: .leading, spacing: 8) {
            if let problem { Text(problem).font(.system(size: 12)).foregroundStyle(Color.csRedText) }
            if let o = open {
                inPlace(o)
            } else {
                // Where and how it runs are picked in "Accept and start" now; only when my clone
                // asks me for a project after it started are they here.
                if asksMode(v), m.takeStep == "wait_project" { modeRow }
                if m.takeStep == "wait_project" {
                    // Follows what is picked in the middle; nothing picked and nothing offered: "Pick a project first", grey.
                    let s = pick.startIn(offered: v.projects)
                    Button(pick.startLabel(offered: v.projects)) { if let s { run(withMode(s.args)) } }
                        .buttonStyle(PillStyle(kind: s == nil ? .disabled : .primary, height: 40, font: 15)).disabled(s == nil || busy)
                        .accessibilityIdentifier("people.take.startIn")
                }
                ForEach(Array(v.buttons.enumerated()), id: \.offset) { _, row in
                    HStack(spacing: 8) {
                        ForEach(row) { b in
                            Button(b.label) { tap(b.id) }
                                .buttonStyle(PillStyle(kind: b.primary ? .primary : row.count == 1 || b.id == "discuss" ? .soft : .white, height: 40, font: 15))
                                .frame(maxWidth: .infinity).disabled(busy)
                        }
                    }
                }
                if v.composer { AskComposer(store: store, peer: m.peer, askId: m.id, name: name) }
            }
        }
    }

    @ViewBuilder private func inPlace(_ o: String) -> some View {
        switch o {
        case "start": startPanel
        case "decline", "giveup":
            let stop = o == "giveup"
            VStack(alignment: .leading, spacing: 8) {
                Text(PT(stop ? "ask.in.giveupAsk" : "ask.in.declineAsk", ["name": name])).font(.system(size: 15, weight: .semibold))
                Text(PT(stop ? "ask.in.giveupBody" : "ask.in.declineAskBody", ["name": name])).font(.system(size: 13)).foregroundStyle(Color.csSecondary)
                    .fixedSize(horizontal: false, vertical: true)
                HStack(spacing: 8) {
                    Button(PT("ask.in.think")) { open = nil }.buttonStyle(PillStyle(kind: .white, height: 36, font: 14))
                    Button(PT(stop ? "ask.in.giveupQuiet" : "ask.in.declineQuiet")) { act(["what": stop ? "giveup" : "decline"]) }
                        .buttonStyle(PillStyle(kind: .danger, height: 36, font: 14))
                    Button(PT("ask.in.sayOne")) {
                        open = stop ? "giveupSay" : "declineSay"
                        run(["what": "words", "about": stop ? "giveup" : "decline"])
                    }
                    .buttonStyle(PillStyle(kind: .primary, height: 36, font: 14))
                }
            }
        case "declineSay", "giveupSay":
            let stop = o == "giveupSay"
            let drafted = m.take["words"]["about"].string == (stop ? "giveup" : "decline") ? m.take["words"]["text"].string
                : m.take["drafted"]["about"].string == (stop ? "giveup" : "decline") ? m.take["drafted"]["text"].string : nil
            VStack(alignment: .leading, spacing: 8) {
                Text(PT("ask.in.sayTitle", ["name": name])).font(.system(size: 15, weight: .semibold))
                if drafted == nil && said.isEmpty {
                    HStack(spacing: 6) { ProgressView().controlSize(.small); Text(PT("ask.in.drafting")).font(.system(size: 13)).foregroundStyle(Color.csSecondary) }
                }
                TextField("", text: $said, axis: .vertical).lineLimit(2...8).modifier(ShortField())
                    .onChange(of: drafted) { _, w in if said.isEmpty { said = w ?? "" } }
                    .onAppear { if said.isEmpty { said = drafted ?? "" } }
                Text(PT("ask.in.sayNote")).font(.system(size: 12)).foregroundStyle(Color.csFaint)
                HStack(spacing: 8) {
                    Button(PT("ask.in.think")) { open = nil }.buttonStyle(PillStyle(kind: .white, height: 36, font: 14))
                    Button(PT(stop ? "ask.in.sendGiveup" : "ask.in.sendDecline")) {
                        act(["what": stop ? "giveup" : "decline", stop ? "note" : "reason": said])
                    }
                    .buttonStyle(PillStyle(kind: .primary, height: 36, font: 14)).disabled(busy)
                }
            }
        case "more":
            VStack(alignment: .leading, spacing: 8) {
                Text(PT("ask.in.more")).font(.system(size: 15, weight: .semibold))
                TextField(PT("ask.in.moreHint"), text: $said, axis: .vertical).lineLimit(2...6).modifier(ShortField())
                Text(PT("ask.in.moreNote1", ["name": name]) + PT("ask.in.moreNote2", ["name": name])).font(.system(size: 12)).foregroundStyle(Color.csFaint)
                    .fixedSize(horizontal: false, vertical: true)
                HStack(spacing: 8) {
                    Button(PT("ask.in.think")) { open = nil }.buttonStyle(PillStyle(kind: .white, height: 36, font: 14))
                    Button(PT("ask.letChange")) { run(["what": "rework", "text": said]) { open = nil; said = "" } }
                        .buttonStyle(PillStyle(kind: said.trimmingCharacters(in: .whitespaces).isEmpty ? .disabled : .primary, height: 36, font: 14))
                        .disabled(said.trimmingCharacters(in: .whitespaces).isEmpty || busy)
                }
            }
        case "secret":
            // "This looks like it contains a password. Hand it to {name} anyway?" before it goes.
            VStack(alignment: .leading, spacing: 8) {
                Text(PT("ask.in.secretAsk", ["name": name])).font(.system(size: 15, weight: .semibold)).fixedSize(horizontal: false, vertical: true)
                if let at = TakeView.heldWhere(m) { Text(at).font(.system(size: 13)).foregroundStyle(Color.csBody).fixedSize(horizontal: false, vertical: true) }
                Text(PT("ask.in.secretBody", ["name": name])).font(.system(size: 13)).foregroundStyle(Color.csSecondary).fixedSize(horizontal: false, vertical: true)
                HStack(spacing: 8) {
                    Button(PT("ask.in.think")) { open = nil }.buttonStyle(PillStyle(kind: .white, height: 36, font: 14))
                    Button(PT("ask.in.deliverAnyway", ["name": name])) { deliver() }.buttonStyle(PillStyle(kind: .danger, height: 36, font: 14)).disabled(busy)
                }
            }
            .accessibilityIdentifier("people.take.secretAsk")
        default: EmptyView()
        }
    }

    private func tap(_ id: String) {
        switch id {
        case "accept", "accept_direct", "unignore":
            if id == "unignore" { act(["what": "unignore"]); return }
            // "Accept and start" first, as a new task; from a web visitor nothing to pick.
            if !m.peer.hasPrefix("web:") { withAnimation(Motion.move) { open = "start" }; return }
            var a: [String: Any] = ["what": "accept"]
            if let p = pick.project ?? v.openIn { a["project"] = p }
            act(withMode(a))
        case "discuss": run(["what": "discuss"])
        case "ignore": act(["what": "ignore"])
        case "decline": open = "decline"
        case "giveup": open = "giveup"
        case "more": open = "more"
        case "send_words":
            // My words, in the chat, hung on the matter; this computer reads it went.
            store.act(["type": "people.say", "peer": m.peer, "text": words, "ask_id": m.id, "client_id": UUID().uuidString])
        case "send_question":
            run(["what": "send_question", "question_id": m.take["words"]["question_id"].string ?? "", "text": words])
        case "drop_question": run(["what": "drop_question", "question_id": m.take["words"]["question_id"].string ?? ""])
        case "deliver":
            if v.secret { withAnimation(Motion.move) { open = "secret" } } else { deliver() }
        case "rework": run(["what": "rework"])
        case "stop_rework": run(["what": "stop_rework"])
        case "go_on": run(["what": "continue_in_task"])
        case "retry": run(["what": "retry"])
        // Not trusted yet: Terminal opens `claude` in that folder once, it asks there (the new task page's way).
        case "open_terminal": if let p = v.failPath { NewTaskPage.openTerminal(p) }
        // Stopped by macOS: System Settings > Privacy & Security > Files and Folders.
        case "open_privacy":
            if let u = URL(string: "x-apple.systempreferences:com.apple.preference.security?Privacy_FilesAndFolders") { NSWorkspace.shared.open(u) }
        case "seen_ok": act(["what": "seen_ok"])
        default: break
        }
    }

    // ---- Permissions

    private static let modes = ["auto", "edits", "ask"]
    private var mode: String { modePick ?? takeMode ?? "auto" }
    private func modeWord(_ x: String, pick: Bool = false) -> String { People.takeModeWord(x, pick: pick) }

    /// Before the task opens: "Accept" there, or "Start in {project}".
    private func asksMode(_ v: TakeView) -> Bool {
        !m.peer.hasPrefix("web:") && (m.takeStep == "wait_project" || v.buttons.joined().contains { $0.id == "accept" || $0.id == "accept_direct" })
    }

    /// The tap carries the way picked when it was never picked for this person, or changed here.
    private func withMode(_ a: [String: Any]) -> [String: Any] {
        var a = a
        if !m.peer.hasPrefix("web:"), modePick != nil || takeMode == nil { a["take_mode"] = mode }
        return a
    }

    private var modeMenu: some View {
        ForEach(Self.modes, id: \.self) { x in
            Button { modePick = x } label: {
                if x == mode { Image(systemName: "checkmark") }
                Text(modeWord(x, pick: true))
                Text(People.takeModeNote(x))
            }
        }
    }

    /// First time from this person: a whole row "Permissions: Automatic (recommended)" and a grey line that it is asked once;
    /// picked before: one small line "Same as last time: Automatic · Change". Under it, who sees the task's conversation.
    @ViewBuilder private var modeRow: some View {
        if takeMode != nil, modePick == nil {
            HStack(spacing: 4) {
                Spacer(minLength: 0)
                Text(PT("ask.in.takeMode.same", ["mode": modeWord(mode)])).font(.system(size: 12)).foregroundStyle(Color.csSecondary)
                Text("·").font(.system(size: 12)).foregroundStyle(Color.csFaint)
                Menu { modeMenu } label: { Text(PT("ask.in.takeMode.change")).font(.system(size: 12, weight: .semibold)).foregroundStyle(Color.csOrangeText) }
                    .menuStyle(.borderlessButton).menuIndicator(.hidden).fixedSize()
                    .accessibilityIdentifier("people.take.modeChange")
                Spacer(minLength: 0)
            }
        } else {
            Menu { modeMenu } label: {
                HStack(spacing: 6) {
                    Text(PT("ask.in.takeMode.row")).font(.system(size: 14)).foregroundStyle(Color.csText)
                    Spacer(minLength: 8)
                    Text(modeWord(mode, pick: true)).font(.system(size: 14)).foregroundStyle(Color.csSecondary).lineLimit(1)
                    Image(systemName: "chevron.up.chevron.down").font(.system(size: 10, weight: .semibold)).foregroundStyle(Color.csFaint)
                }
                .padding(.horizontal, 14).frame(height: 40).contentShape(Rectangle())
                .background(RoundedRectangle(cornerRadius: 12, style: .continuous).fill(Color.csInset))
            }
            .menuStyle(.button).buttonStyle(.plain).menuIndicator(.hidden)
            .accessibilityIdentifier("people.take.mode")
            Text(PT("ask.in.takeMode.once", ["name": name])).font(.system(size: 12)).foregroundStyle(Color.csFaint)
                .fixedSize(horizontal: false, vertical: true)
        }
        Text(PT("ask.in.takeMode.seen", ["name": name])).font(.system(size: 12)).foregroundStyle(Color.csFaint)
            .frame(maxWidth: .infinity, alignment: takeMode != nil && modePick == nil ? .center : .leading)
            .fixedSize(horizontal: false, vertical: true)
    }

    // ---- Accept and start: where, how it may run, a word for my
    // clone if I like; the round button starts it, and the task's own page opens once the computer has it.

    @State private var startSay = ""
    @State private var startFind = false
    @State private var started = false
    @FocusState private var startWriting: Bool

    private var startPanel: some View {
        let hint = v.openIn
        let chosen = startFind ? nil : (pick.project ?? hint ?? projects.first)
        let list = ([hint].compactMap { $0 } + projects).reduce(into: [String]()) { if !$0.contains($1) { $0.append($1) } }
        return VStack(alignment: .leading, spacing: 10) {
            HStack {
                Text(PT("ask.in.startPage")).font(.system(size: 16, weight: .bold))
                Spacer()
                Button { withAnimation(Motion.move) { open = nil } } label: { Image(systemName: "xmark").font(.system(size: 12, weight: .semibold)).foregroundStyle(Color.csSecondary) }
                    .buttonStyle(.plain).help(PT("ask.in.think")).keyboardShortcut(.cancelAction)
            }
            Text(PT("ask.in.whereQ")).font(.system(size: 12)).foregroundStyle(Color.csSecondary)
            HStack(spacing: 8) {
                Menu {
                    ForEach(list, id: \.self) { p in
                        Button { pick.choose(project: p); startFind = false } label: {
                            if chosen == p { Label(p == hint ? p + " · " + PT("ask.in.startSuggested") : p, systemImage: "checkmark") } else { Text(p == hint ? p + " · " + PT("ask.in.startSuggested") : p) }
                        }
                    }
                    Divider()
                    Button(PT("ask.in.startFind")) { startFind = true }
                } label: {
                    Text((chosen ?? PT("ask.in.startFind")) + " ⌄").font(.system(size: 13, weight: .medium)).foregroundStyle(Color.csText)
                        .padding(.horizontal, 12).frame(height: 30)
                        .background(Capsule().fill(Color.csInset)).overlay(Capsule().strokeBorder(Color.csLine, lineWidth: 1))
                }
                .menuStyle(.borderlessButton).menuIndicator(.hidden).fixedSize().accessibilityIdentifier("people.take.startWhere")
                Menu { modeMenu } label: {
                    Text(modeWord(mode, pick: true) + " ⌄").font(.system(size: 13)).foregroundStyle(Color.csSecondary)
                        .padding(.horizontal, 12).frame(height: 30)
                        .background(Capsule().fill(Color.csInset))
                }
                .menuStyle(.borderlessButton).menuIndicator(.hidden).fixedSize().accessibilityIdentifier("people.take.startMode")
                Spacer()
            }
            Text(startFind ? PT("ask.in.startFindSub") : chosen != nil && chosen == hint ? PT("ask.in.startWhy", ["project": chosen ?? ""]) : "")
                .font(.system(size: 12)).foregroundStyle(Color.csFaint)
            HStack(alignment: .bottom, spacing: 6) {
                WriteArea(text: $startSay, label: PT("ask.in.startSay"), hint: PT("ask.in.startSay"), focused: $startWriting, send: { go(chosen) }, id: "people.take.startSay", low: true)
                SendRound(state: started ? .done : busy ? .busy : .ready, help: PT("ask.in.startGo")) { go(chosen) }
            }
            .modifier(WriteBoxLook())
        }
        .padding(14).cardBox(radius: 16)
        .onAppear { startWriting = true }
    }

    /// Accepted with where and how; the word for my clone waits for the task (`TakeStart`), and its page opens then.
    private func go(_ project: String?) {
        guard !started else { return }
        var a: [String: Any] = ["what": "accept"]
        if let project { a["project"] = project }
        let note = startSay.trimmingCharacters(in: .whitespacesAndNewlines)
        TakeStart.opening[m.id] = (note, Date())
        withAnimation(Motion.move) { started = true }
        NSHapticFeedbackManager.defaultPerformer.perform(.levelChange, performanceTime: .now)
        act(withMode(a))
    }

    private func deliver() { run(["what": "deliver", "delivery_id": m.take["delivery"]["delivery_id"].string ?? ""]) { open = nil } }

    /// Something I do on the matter myself (`people.ask.act`).
    private func act(_ a: [String: Any]) {
        busy = true
        Task {
            var x = a
            (x["type"], x["ask_id"], x["peer"]) = ("people.ask.act", m.id, m.peer)
            let r = await PeopleCall.run(store, x)
            busy = false
            if r["ok"].bool == true { (problem, open) = (nil, nil) } else { problem = r["error"].string == "gone" ? PT("ask.in.refused") : PT("ask.notSaved") }
        }
    }

    /// Something this computer does for it (`people.ask.run`, the phone's `ask.run`): waits up to 20 s for it.
    private func run(_ a: [String: Any], then: @escaping () -> Void = {}) {
        busy = true
        Task {
            var x = a
            (x["type"], x["ask_id"], x["peer"], x["seen_version"]) = ("people.ask.run", m.id, m.peer, m.version)
            let r = await PeopleCall.run(store, x, timeout: 40)
            busy = false
            if r["ok"].bool == true {
                problem = nil
                then()
            } else {
                let e = r["error"].string ?? ""
                problem = e == "refused" ? (AskText.str(r["result"]["card_text"]) ?? PT("ask.in.refused")) : e == "unsupported" ? PT("ask.in.pcOld") : PT("ask.in.runFailed")
            }
        }
    }
}

/// A matter just accepted with "Accept and start": the word for my clone, sent into its task once the computer has opened it,
/// and that task's page opened; given up after half a minute.
@MainActor enum TakeStart {
    static var opening: [String: (note: String, at: Date)] = [:]

    /// The task came: the word goes in, and true when its page should open now.
    static func arrived(_ store: StateStore, ask: String, task: String) -> Bool {
        guard let o = opening.removeValue(forKey: ask) else { return false }
        guard Date().timeIntervalSince(o.at) < 30 else { return false }
        if !o.note.isEmpty { store.act(["type": "say", "task_id": task, "text": o.note]) }
        return true
    }
}
