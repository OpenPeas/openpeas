import AppKit
import QuickLookUI
import SwiftUI

// A conversation with one person: white,
// rounded 22 as a task's conversation; the top bar, the lines, the write box. The lines are never in
// the state: fetched with `people.thread` when the person's `rev` moves.

/// What the page holds of one conversation while it is open.
@MainActor
@Observable
final class ChatLines {
    var peer = ""
    var lines: [ChatLine] = []
    var older = false
    var filling = false
    var rev = -1
    var loading = false

    func load(_ store: StateStore, peer: String, rev: Int, older before: Bool = false) async {
        if peer != self.peer {
            self.peer = peer
            lines = []
            self.rev = -1
        }
        guard before || rev != self.rev, !loading else { return }
        // Screenshots and the layout sweep (scripts/scenarios_people.py): the fake core answers no
        // action, so a scenario carries its lines in the state.
        let shot = store.people["_lines"][peer]
        if !shot.isNull {
            lines = shot.array.map(ChatLine.init)
            self.rev = rev
            return
        }
        loading = true
        defer { loading = false }
        var a: [String: Any] = ["type": "people.thread", "peer": peer, "limit": 60]
        if before, let first = lines.first { a["before"] = Int64(first.at) }
        guard let body = try? JSONSerialization.data(withJSONObject: a),
              let r = try? await store.client.action(json: body), r["ok"] as? Bool == true,
              let data = try? JSONSerialization.data(withJSONObject: r),
              let j = try? JSONDecoder().decode(JSON.self, from: data), self.peer == peer else { return }
        // A chat deleted from the list here: what came before stays hidden (PeopleMarks), and nothing older is offered
        let cut = PeopleMarks.shared.hidden[peer] ?? 0
        let all = j["lines"].array.map(ChatLine.init)
        let got = all.filter { $0.at > cut }
        if before {
            lines = got + lines
        } else {
            lines = got
            self.rev = rev
        }
        if !before || lines.count == got.count { older = got.count == all.count && (j["older"].bool ?? false) }
        filling = j["filling"].bool ?? false
    }
}

struct PeopleChat: View {
    let store: StateStore
    let route: MainRoute
    let s: PeopleState
    let peer: String
    let wide: Bool
    @State private var chat = ChatLines()
    @State private var text = ""
    @State private var files: [URL] = []
    @State private var problem: String?
    @State private var viewing: URL?
    @FocusState private var writing: Bool
    @Environment(\.controlActiveState) private var active

    var body: some View {
        let p = s.person(peer)
        VStack(spacing: 0) {
            if let p { bar(p) }
            Rectangle().fill(Color.csLine).frame(height: 1)
            // Unfinished matters: one a row, at most 3.
            if let p { PeopleAskBox(store: store, route: route, p: p) }
            lines(p)
            if let p { box(p) }
        }
        .cardBox(radius: 22)
        .task(id: "\(peer)|\(p?.rev ?? 0)") { await chat.load(store, peer: peer, rev: p?.rev ?? 0); seen() }
        .onChange(of: active) { _, _ in seen() }
        .onAppear { loadDraft(); CloneFace.shared.load(store) }
        .onChange(of: peer) { _, _ in loadDraft() }
        .sheet(isPresented: Binding(get: { viewing != nil }, set: { if !$0 { viewing = nil } })) {
            if let v = viewing { PictureViewer(pictures: [v], at: 0, remove: { _ in }, close: { viewing = nil }) }
        }
        .accessibilityIdentifier("people.chat")
    }

    // ---- the top bar

    private func bar(_ p: Person) -> some View {
        HStack(spacing: 10) {
            if !wide {
                let b = Button { route.closePerson() } label: { RoundIcon(symbol: "chevron.left") }
                b.buttonStyle(.plain).keyboardShortcut("[", modifiers: .command).help(L("mini.back")).accessibilityLabel(L("mini.back"))
            }
            // No picture on top: the name opens their page, so does each
            // picture by their lines; under it the tier as a pill that shows it can be switched.
            VStack(alignment: .leading, spacing: 3) {
                Button { route.peopleSub = "profile" } label: {
                    Text(p.shown).font(.system(size: 15, weight: .semibold)).lineLimit(1)
                }
                .buttonStyle(.plain).help(L("p.contactChat.avatar %@", p.shown))
                tierMenu(p)
            }
            Spacer(minLength: 6)
        }
        .padding(.horizontal, 14).padding(.vertical, 10)
    }

    /// 「Clone replies ⌄」: the three tiers, a small line under each; greyed while
    /// the clone is offline.
    private func tierMenu(_ p: Person) -> some View {
        let c = CloneState(store), off = !c.there || !c.awake || !c.online
        return Menu {
            if off { Text(L("p.mac.cloneOffline %@", p.shown)) }
            ForEach(["me", "receive", "receive_work"], id: \.self) { t in
                Button { store.act(["type": "people.set", "peer": p.id, "tier": t]) } label: {
                    // The small line under each (clone.tier*Note), as the phone's menu.
                    if t == p.tier { Image(systemName: "checkmark") }
                    Text(People.tierWord(t))
                    Text(People.tierNote(t, p.shown))
                }
                .disabled(off)
            }
        } label: {
            TierPill(word: off ? L("p.contactProfile.cloneOffline") : People.tierWord(p.tier), clone: !off && p.tier != "me")
        }
        // .button + .plain keeps the pill as drawn (borderlessButton draws the label as plain words).
        .menuStyle(.button).buttonStyle(.plain).menuIndicator(.hidden).fixedSize()
        .accessibilityIdentifier("people.tier")
    }

    // ---- the lines

    @ViewBuilder private func lines(_ p: Person?) -> some View {
        let name = p?.shown ?? ""
        ScrollViewReader { sv in
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 10) {
                    if chat.older {
                        Button(L("p.mac.loadOlder")) { Task { await chat.load(store, peer: peer, rev: p?.rev ?? 0, older: true) } }
                            .buttonStyle(.plain).font(.system(size: 12)).foregroundStyle(Color.csSecondary).frame(maxWidth: .infinity)
                    } else if chat.filling {
                        Text(L("p.mac.older")).font(.system(size: 12)).foregroundStyle(Color.csFaint).frame(maxWidth: .infinity)
                    }
                    if chat.lines.isEmpty && chat.rev >= 0 {
                        Text(L("p.contactChat.empty")).font(.system(size: 14)).foregroundStyle(Color.csSecondary)
                            .frame(maxWidth: .infinity).padding(.top, 40)
                    }
                    if let p { warnings(p) }
                    ForEach(ChatView.items(ChatView.withTierLines(chat.lines, p?.tierLog ?? [], more: chat.older || chat.filling))) { it in
                        switch it {
                        case .time(let t):
                            Text(ChatView.timeWords(t)).font(.system(size: 12)).foregroundStyle(Color.csFaint).frame(maxWidth: .infinity)
                        case .line(let l) where l.kind == "note":
                            // A tier move: only I see it, in the middle.
                            Text(l.text ?? "").font(.system(size: 12)).foregroundStyle(Color.csFaint).multilineTextAlignment(.center)
                                .frame(maxWidth: .infinity).fixedSize(horizontal: false, vertical: true).id(l.id)
                        case .line(let l):
                            PeopleBubble(store: store, line: l, person: p, name: name, me: myFace, open: open, retry: { retry(l) }, online: s.online,
                                         profile: { route.peopleSub = "profile" })
                                .id(l.id)
                        }
                    }
                    Color.clear.frame(height: 1).id("end")
                }
                .padding(.horizontal, 16).padding(.vertical, 14)
            }
            .onChange(of: chat.lines.last?.id) { _, _ in withAnimation(Motion.move) { sv.scrollTo("end", anchor: .bottom) } }
            .onAppear { sv.scrollTo("end", anchor: .bottom) }
        }
        .frame(maxHeight: .infinity)
    }

    /// Their key changed, a check failed, they cannot be reached.
    @ViewBuilder private func warnings(_ p: Person) -> some View {
        let say: String? = switch (p.keyWarning, p.reach) {
        case ("account", _): L("p.contactChat.keyChanged %@", p.shown)
        case ("device", _): L("p.contactChat.keyWarn %@", p.shown)
        case (_, "unreachable"): L("p.contactChat.cantReach %@", p.shown)
        case (_, "needs_update"): L("p.contactChat.needsUpdate %@", p.shown)
        default: nil
        }
        if let say {
            VStack(alignment: .leading, spacing: 8) {
                Text(say).font(.system(size: 13)).foregroundStyle(Color.csBody).fixedSize(horizontal: false, vertical: true)
                if p.keyWarning == "account" {
                    Button(L("p.contactChat.keyChangedOk")) { store.act(["type": "people.accept_key", "peer": p.id]) }
                        .buttonStyle(PillStyle(kind: .soft, height: 30, font: 13))
                }
            }
            .padding(12).frame(maxWidth: .infinity, alignment: .leading)
            .background(RoundedRectangle(cornerRadius: 14, style: .continuous).fill(Color.csInset))
        }
    }

    /// My picture: no name given yet falls back to my email's first letter, never "·".
    private var myFace: (image: NSImage?, name: String) {
        let owner = CloneState(store).owner
        return (CloneFace.shared.image, owner.isEmpty ? People.emailPrefix(s.myEmail) : owner)
    }

    // ---- the write box (the task conversation's own parts)

    private func box(_ p: Person) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            if s.termsNeeded { PeopleTermsLine(store: store) }
            if let problem { Text(problem).font(.system(size: 12)).foregroundStyle(Color.csRedText) }
            VStack(alignment: .leading, spacing: 6) {
                if !files.isEmpty { PickedFiles(files: $files) }
                HStack(alignment: .bottom, spacing: 6) {
                    plus(p)
                    if canEntrust(p) {
                        // "Hand off a task" as a coloured list icon on the box (the label alone was easy to miss, and an icon
                        // reads the same in every language; the icon is assets/icon/entrust.svg).
                        Button { route.peopleSub = "give" } label: { EntrustIcon(size: 20).frame(width: 32, height: 32).contentShape(Rectangle()) }
                            .buttonStyle(.plain).help(L("p.contactChat.entrust")).accessibilityLabel(L("p.contactChat.entrust"))
                            .accessibilityIdentifier("people.entrust")
                    }
                    WriteArea(text: $text, label: L("p.contactChat.placeholder %@", p.shown), hint: L("p.contactChat.placeholder %@", p.shown),
                              focused: $writing, send: { send(p) }, id: "people.write", low: true,
                              paste: p.reach == "unreachable" ? nil : { urls in _ = Picked.add(urls, to: &files) })
                        .onChange(of: text) { _, t in saveDraft(t) }
                    Button { send(p) } label: {
                        Image(systemName: "arrow.up").font(.system(size: 14, weight: .bold)).foregroundStyle(.white)
                            .frame(width: 32, height: 32).background(Circle().fill(canSend ? Color.csOrange : Color.csDotGray))
                    }
                    .buttonStyle(.plain).disabled(!canSend).help(L("p.contactChat.send")).accessibilityLabel(L("p.contactChat.send"))
                }
            }
            .modifier(WriteBoxLook())
            .onDrop(of: [.fileURL], isTargeted: nil) { items in
                for i in items {
                    _ = i.loadObject(ofClass: URL.self) { u, _ in
                        if let u { Task { @MainActor in _ = Picked.add([u], to: &files) } }
                    }
                }
                return true
            }
        }
        .padding(.horizontal, 14).padding(.vertical, 12)
    }

    /// "＋": "Hand over a task…", "Picture or file…".
    private func plus(_ p: Person) -> some View {
        Menu {
            // "Hand over a task…" is the icon beside "＋" when it can be done; when it can't (a web visitor, an
            // old App, someone who can't get my messages) the icon is not there and the menu says why.
            if !canEntrust(p) {
                Button(L("p.mac.entrust")) {}.disabled(true)
                Text(L("p.contactChat.entrustWebOnly %@", p.shown))
            }
            Button(L("p.mac.pickFile")) { pick() }
        } label: {
            Image(systemName: "plus").font(.system(size: 17, weight: .medium)).foregroundStyle(Color.csBody).frame(width: 32, height: 32)
        }
        .menuStyle(.borderlessButton).menuIndicator(.hidden).fixedSize()
        .help(L("p.contactChat.plus")).accessibilityLabel(L("p.contactChat.plus"))
    }

    private func canEntrust(_ p: Person) -> Bool { p.canAsk != false && !p.id.hasPrefix("web:") && p.reach != "unreachable" && !p.gone }

    private var canSend: Bool { !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || !files.isEmpty }

    private func pick() {
        let o = NSOpenPanel()
        o.allowsMultipleSelection = true
        o.canChooseDirectories = false
        guard o.runModal() == .OK else { return }
        problem = Picked.add(o.urls, to: &files)
    }

    private func send(_ p: Person) {
        guard canSend else { return }
        var a: [String: Any] = ["type": "people.say", "peer": p.id, "text": text, "client_id": UUID().uuidString]
        if !files.isEmpty { a["files"] = files.map(\.path) }
        store.act(a)
        text = ""
        files = []
        problem = nil
    }

    private func retry(_ l: ChatLine) { store.act(["type": "people.resend", "peer": peer, "msg_id": l.id]) }

    /// A file of a line: opened in the system's quick look (a picture in the viewer).
    private func open(_ l: ChatLine, _ n: Int) {
        Task {
            guard let body = try? JSONSerialization.data(withJSONObject: ["type": "people.file", "peer": peer, "msg_id": l.id, "n": n]),
                  let r = try? await store.client.action(json: body, timeout: 300), let path = r["path"] as? String else { return }
            let u = URL(fileURLWithPath: path)
            if Picked.isPicture(u) { viewing = u } else { NSWorkspace.shared.open(u) }
        }
    }

    /// Looked at: the newest of their lines is shown, the window in front.
    private func seen() {
        guard active == .key, let last = chat.lines.last(where: { !$0.mine }) else { return }
        store.act(["type": "people.read", "peer": peer, "upto_msg_id": last.id])
    }

    // ---- what was written and not sent: kept by the core, one a person

    private func loadDraft() {
        Task {
            guard let body = try? JSONSerialization.data(withJSONObject: ["type": "people.draft.get", "peer": peer]),
                  let r = try? await store.client.action(json: body) else { return }
            text = r["text"] as? String ?? ""
        }
    }

    private func saveDraft(_ t: String) {
        store.act(["type": "people.draft", "peer": peer, "text": t])
    }
}

/// One line: their picture and theirs on the left, mine on the right; a clone's words under a grey
/// line naming it; pictures and files on small cards; right-click to copy, take back, report, save.
struct PeopleBubble: View {
    let store: StateStore
    let line: ChatLine
    let person: Person?
    let name: String
    let me: (image: NSImage?, name: String)
    let open: (ChatLine, Int) -> Void
    let retry: () -> Void
    var online = true
    var profile: () -> Void = {}
    static let widest: CGFloat = 420

    var body: some View {
        HStack(alignment: .top, spacing: 8) {
            if line.mine { Spacer(minLength: 40) } else { face }
            VStack(alignment: line.mine ? .trailing : .leading, spacing: 4) {
                if let c = ChatView.cloneLabel(line, name: name) {
                    Text(c).font(.system(size: 12)).foregroundStyle(Color.csFaint)
                }
                content
                under
            }
            .frame(maxWidth: Self.widest, alignment: line.mine ? .trailing : .leading)
            if line.mine { face } else { Spacer(minLength: 40) }
        }
        .frame(maxWidth: .infinity)
        .accessibilityElement(children: .combine)
    }

    @ViewBuilder private var face: some View {
        if line.mine {
            PeopleFace(path: nil, image: me.image, name: me.name, size: 32)
        } else {
            Button(action: profile) { PeopleFace(path: person?.face, name: name, email: person?.email, size: 32) }
                .buttonStyle(.plain).help(L("p.contactChat.avatar %@", name))
        }
    }

    /// Light green for a clone's words, mine or theirs (green is the clone on these pages, the phone's `bubbleClone`).
    private var ground: Color { line.byClone ? .csCloneBubble : line.mine ? .csMine : .csInset }

    @ViewBuilder private var content: some View {
        switch line.kind {
        case "retracted":
            Text(line.mine ? L("p.contactChat.youRetracted") : L("p.contactChat.theyRetracted %@", name))
                .font(.system(size: 13)).foregroundStyle(Color.csFaint)
        case "unreadable":
            Text(L("p.contactChat.lost %@", name)).font(.system(size: 13)).foregroundStyle(Color.csFaint)
        case "other":
            Text(L("p.contactChat.unknown %@", name)).font(.system(size: 13)).foregroundStyle(Color.csFaint)
        default:
            VStack(alignment: line.mine ? .trailing : .leading, spacing: 6) {
                ForEach(Array(line.files.enumerated()), id: \.offset) { i, f in fileCard(f, i) }
                if let t = line.text, !t.isEmpty {
                    Text(t).font(.system(size: 15)).lineSpacing(3).textSelection(.enabled)
                        .padding(.horizontal, 12).padding(.vertical, 8)
                        .background(RoundedRectangle(cornerRadius: 16, style: .continuous).fill(ground))
                        .fixedSize(horizontal: false, vertical: true)
                        .contextMenu { menu }
                }
            }
        }
    }

    @ViewBuilder private var menu: some View {
        if let t = line.text, !t.isEmpty {
            Button(L("p.contactChat.copy")) {
                NSPasteboard.general.clearContents()
                NSPasteboard.general.setString(t, forType: .string)
            }
        }
        if line.mine && line.canRetract && line.who == "me" {
            Button(L("p.contactChat.retract")) { store.act(["type": "people.retract", "peer": person?.id ?? "", "msg_id": line.id]) }
        }
        if !line.mine, let p = person {
            Button(L(line.byClone ? "p.contactChat.reportClone" : "p.contactChat.report")) {
                store.act(["type": "people.report", "peer": p.id, "msg_id": line.id, "reason": "other", "recent": false])
            }
        }
    }

    private func fileCard(_ f: ChatFile, _ i: Int) -> some View {
        Button { if !f.expired { open(line, i) } } label: {
            HStack(spacing: 10) {
                if f.picture, let t = f.thumb, let d = Data(base64Encoded: t), let img = NSImage(data: d) {
                    Image(nsImage: img).resizable().scaledToFill().frame(width: 56, height: 56)
                        .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
                } else {
                    Image(systemName: f.picture ? "photo" : "doc").font(.system(size: 20)).foregroundStyle(Color.csSecondary)
                        .frame(width: 40, height: 40).background(RoundedRectangle(cornerRadius: 10).fill(Color.csInset))
                }
                VStack(alignment: .leading, spacing: 2) {
                    Text(f.name).font(.system(size: 13, weight: .semibold)).lineLimit(1).truncationMode(.middle)
                    Text(f.expired ? L("p.mac.expired") : ByteCountFormatter.string(fromByteCount: Int64(f.size), countStyle: .file))
                        .font(.system(size: 12)).foregroundStyle(Color.csFaint)
                }
            }
            .padding(8).frame(maxWidth: 280, alignment: .leading)
            .background(RoundedRectangle(cornerRadius: 14, style: .continuous).strokeBorder(Color.csLine, lineWidth: 1))
        }
        .buttonStyle(.plain).disabled(f.expired)
        .contextMenu {
            if let path = f.path {
                Button(L("p.mac.saveAs")) { saveCopy(path, f.name) }
                Button(L("p.mac.showInFinder")) { NSWorkspace.shared.activateFileViewerSelecting([URL(fileURLWithPath: path)]) }
            }
            menu
        }
    }

    private func saveCopy(_ path: String, _ name: String) {
        let p = NSSavePanel()
        p.nameFieldStringValue = name
        p.directoryURL = FileManager.default.urls(for: .downloadsDirectory, in: .userDomainMask).first
        guard p.runModal() == .OK, let u = p.url else { return }
        try? FileManager.default.removeItem(at: u)
        try? FileManager.default.copyItem(at: URL(fileURLWithPath: path), to: u)
    }

    @ViewBuilder private var under: some View {
        if line.state == "sending" || line.state == "uploading" {
            if !online { Text(L("p.contactChat.waiting")).font(.system(size: 12)).foregroundStyle(Color.csFaint) }
        } else if let (w, bad) = ChatView.stateWords(line, name: name, stuck: person.map { $0.reach == "unreachable" || $0.gone } ?? false) {
            if line.state == "failed" && bad {
                Button(w, action: retry).buttonStyle(.plain).font(.system(size: 12)).foregroundStyle(Color.csRedText)
            } else {
                Text(w).font(.system(size: 12)).foregroundStyle(bad ? Color.csRedText : Color.csFaint)
            }
        }
    }
}

/// The tier under the name: a pill that shows it can be switched; light green while the
/// clone answers for me, grey for "I’ll reply myself" and an offline clone; a small arrow at the end.
struct TierPill: View {
    let word: String
    let clone: Bool
    var body: some View {
        HStack(spacing: 4) {
            Text(word).lineLimit(1)
            Image(systemName: "chevron.down").font(.system(size: 8, weight: .bold))
        }
        .font(.system(size: 12, weight: .medium))
        .foregroundStyle(clone ? Color.csClonePillText : Color.csSecondary)
        .padding(.horizontal, 9).frame(height: 22)
        .background(Capsule().fill(clone ? Color.csClonePill : Color.csInset))
    }
}

/// "Hand off a task" (the phone's ui/EntrustIcon.tsx, assets/icon/entrust.svg): three coloured rings and three
/// lines, no frame.
struct EntrustIcon: View {
    let size: CGFloat
    @Environment(\.colorScheme) private var scheme
    var body: some View {
        Canvas { ctx, sz in
            let k = sz.width / 24
            let line = scheme == .dark ? Color(red: 0x98 / 255, green: 0x98 / 255, blue: 0x9F / 255) : Color(red: 0xA9 / 255, green: 0xA2 / 255, blue: 0x94 / 255)
            let rows: [(Color, CGFloat)] = [(Color(red: 0x2D / 255, green: 0xB1 / 255, blue: 0x4F / 255), 4.5),
                                            (Color(red: 0xFF / 255, green: 0xBE / 255, blue: 0x1A / 255), 12),
                                            (Color(red: 0xF7 / 255, green: 0x7B / 255, blue: 0x12 / 255), 19.5)]
            for (c, y) in rows {
                ctx.stroke(Path(ellipseIn: CGRect(x: (4 - 2.25) * k, y: (y - 2.25) * k, width: 4.5 * k, height: 4.5 * k)), with: .color(c), lineWidth: 2 * k)
                var p = Path()
                p.move(to: CGPoint(x: 10.5 * k, y: y * k))
                p.addLine(to: CGPoint(x: 22 * k, y: y * k))
                ctx.stroke(p, with: .color(line), style: StrokeStyle(lineWidth: 1.9 * k, lineCap: .round))
            }
        }
        .frame(width: size, height: size)
        .accessibilityHidden(true)
    }
}
