import AppKit
import SwiftUI

// A person's page (every row and every confirmation is the phone's
// contact-profile.md): white cards on the page's ground, laid out as 「Your clone › People it remembers」 opens one.

struct PeopleProfile: View {
    let store: StateStore
    let route: MainRoute
    let s: PeopleState
    let peer: String
    @State private var editing = false
    @State private var remark = ""
    /// `report`, `block`, `delete` opened in place.
    @State private var open: String?
    @State private var copied = false
    /// "Finished", "Ignored" (people.asks): a row each only when there is one.
    @State private var done: [JSON] = []
    @State private var ignored: [JSON] = []
    @FocusState private var typing: Bool

    var body: some View {
        if let p = s.person(peer) {
            ScrollView {
                VStack(alignment: .leading, spacing: 12) {
                    PageBar(title: p.shown, back: { route.peopleSub = nil })
                    head(p)
                    // Someone who can't get my messages keeps only: picture, name, email, "Can’t get your messages right now",
                    // the note, the done / ignored matters, report, block, delete.
                    let stuck = p.reach == "unreachable" || p.gone
                    VStack(spacing: 0) {
                        remarkRow(p)
                        if !stuck {
                            line
                            tierRow(p)
                            line
                            takeModeRow(p)
                            line
                            muteRow(p)
                        }
                        if !done.isEmpty {
                            line
                            pastRow(L("p.contactProfile.done"), done.count, "past:done")
                        }
                        if !ignored.isEmpty {
                            line
                            pastRow(L("p.contactProfile.ignored"), ignored.count, "past:ignored")
                        }
                    }
                    .cardBox(radius: 22)
                    VStack(spacing: 0) {
                        button(L("p.contactProfile.report"), "report", red: false)
                        line
                        button(L("p.contactProfile.block"), "block", red: true)
                        line
                        button(L("p.contactProfile.delete"), "delete", red: true)
                    }
                    .cardBox(radius: 22)
                    switch open {
                    case "report": PeopleReport(store: store, p: p) { open = nil }
                    case "block":
                        PeopleConfirm(title: L("p.contactProfile.blockTitle %@", p.shown), text: L("p.contactProfile.blockBody %@", p.shown),
                                      yes: L("p.contactProfile.blockConfirm"), no: L("p.contactProfile.think")) { ok in
                            open = nil
                            if ok { store.act(["type": "people.block", "peer": p.id]); route.closePerson() }
                        }
                    case "delete":
                        PeopleConfirm(title: L("p.contactProfile.deleteTitle %@", p.shown), text: L("p.contactProfile.deleteBody %@", p.shown),
                                      yes: L("p.contactProfile.deleteConfirm"), no: L("p.contactProfile.keep")) { ok in
                            open = nil
                            if ok { store.act(["type": "people.remove", "peer": p.id]); route.closePerson() }
                        }
                    default: EmptyView()
                    }
                }
                .padding(.bottom, 14)
            }
            .accessibilityIdentifier("people.profile")
            .task(id: p.rev) { await loadPast(p.id) }
        }
    }

    private func loadPast(_ peer: String) async {
        // Screenshots: the fake core answers no action, a scenario carries the lists in the state.
        let shot = store.people["_past"]
        if !shot.isNull {
            done = shot["done"].array
            ignored = shot["ignored"].array
            return
        }
        done = await PeopleCall.run(store, ["type": "people.asks", "peer": peer, "which": "done"])["items"].array
        ignored = await PeopleCall.run(store, ["type": "people.asks", "peer": peer, "which": "ignored"])["items"].array
    }

    private func pastRow(_ title: String, _ n: Int, _ sub: String) -> some View {
        Button { route.peopleSub = sub } label: {
            HStack {
                Text(title).font(.system(size: 15)).foregroundStyle(Color.csText)
                Spacer()
                Text(PT("ask.in.jian", ["n": n])).font(.system(size: 15)).foregroundStyle(Color.csSecondary)
                RowChevron()
            }
            .padding(.horizontal, 16).padding(.vertical, 12).contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }

    private var line: some View { Rectangle().fill(Color.csLine).frame(height: 1).padding(.leading, 16) }

    private func head(_ p: Person) -> some View {
        HStack(spacing: 14) {
            PeopleFace(path: p.face, name: p.shown, email: p.email, size: 64)
            VStack(alignment: .leading, spacing: 3) {
                Text(p.shown).font(.system(size: 20, weight: .bold))
                // A note given: their own name small under it.
                if let n = p.name, p.remark != nil, !n.isEmpty { Text(n).font(.system(size: 13)).foregroundStyle(Color.csSecondary) }
                if let e = p.email {
                    // Click to copy, "Copied" for a moment.
                    Button {
                        NSPasteboard.general.clearContents()
                        NSPasteboard.general.setString(e, forType: .string)
                        withAnimation(Motion.move) { copied = true }
                        DispatchQueue.main.asyncAfter(deadline: .now() + 1.6) { withAnimation(Motion.move) { copied = false } }
                    } label: {
                        HStack(spacing: 6) {
                            Text(e).foregroundStyle(Color.csSecondary)
                            if copied { Label(L("p.myCode.copied"), systemImage: "checkmark").foregroundStyle(Color.csOkFg) }
                        }
                        .font(.system(size: 13))
                    }
                    .buttonStyle(.plain).help(L("p.contactChat.copy")).accessibilityIdentifier("people.profile.email")
                }
                if p.reach == "unreachable" || p.gone { Text(L("p.contactProfile.cantReach")).font(.system(size: 13)).foregroundStyle(Color.csFaint) }
                if !(p.reach == "unreachable" || p.gone) {
                    // "Message" solid, "Hand off a task" light; a web visitor only "Message". Opened from the
                    // conversation, "Message" is going back to it.
                    HStack(spacing: 8) {
                        Button(L("p.contactProfile.talk")) { route.peopleSub = nil }.buttonStyle(PillStyle(kind: .primary, height: 32, font: 14)).fixedSize()
                        if p.canAsk != false && !p.id.hasPrefix("web:") {
                            Button(L("p.contactChat.entrust")) { route.peopleSub = "give" }.buttonStyle(PillStyle(kind: .soft, height: 32, font: 14)).fixedSize()
                        }
                    }
                    .padding(.top, 6)
                }
            }
            Spacer()
        }
        .padding(.horizontal, 6)
    }

    /// "Nickname": opened in place into a field, "Done" closes it; empty is no note.
    private func remarkRow(_ p: Person) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                Text(L("p.contactProfile.remark")).font(.system(size: 15))
                Spacer()
                if !editing {
                    Text(p.remark ?? L("p.contactProfile.none")).font(.system(size: 15)).foregroundStyle(Color.csSecondary)
                    RowChevron()
                }
            }
            if editing {
                TextField(L("p.contactProfile.remark"), text: $remark).modifier(ShortField()).focused($typing).onSubmit { done(p) }
                HStack {
                    Text(L("p.contactProfile.remarkNote")).font(.system(size: 12)).foregroundStyle(Color.csFaint)
                    Spacer()
                    Button(L("p.contactProfile.ok")) { done(p) }.buttonStyle(PillStyle(kind: .soft, height: 30, font: 13))
                }
            }
        }
        .padding(.horizontal, 16).padding(.vertical, 12)
        .contentShape(Rectangle())
        .onTapGesture { if !editing { remark = p.remark ?? ""; editing = true; typing = true } }
    }

    private func done(_ p: Person) {
        store.act(["type": "people.set", "peer": p.id, "alias": remark])
        editing = false
    }

    /// "When {name} reaches you": the system menu, as on top of the conversation.
    private func tierRow(_ p: Person) -> some View {
        let c = CloneState(store), off = !c.there || !c.awake || !c.online
        return HStack {
            Text(L("p.contactChat.yourClone")).font(.system(size: 15))
            Spacer()
            Menu {
                ForEach(["me", "receive", "receive_work"], id: \.self) { t in
                    Button { store.act(["type": "people.set", "peer": p.id, "tier": t]) } label: {
                        if t == p.tier { Image(systemName: "checkmark") }
                        Text(People.tierWord(t))
                        Text(People.tierNote(t, p.shown))
                    }
                    .disabled(off)
                }
            } label: {
                Text(off ? L("p.contactProfile.cloneOffline") : People.tierWord(p.tier)).font(.system(size: 15))
                    .foregroundStyle(!off && p.tier != "me" ? Color.csClonePillText : Color.csSecondary)
            }
            .menuStyle(.borderlessButton).fixedSize()
        }
        .padding(.horizontal, 16).padding(.vertical, 12)
    }

    /// "Permissions for their tasks": picked with the first accept, changed here; the system menu.
    private func takeModeRow(_ p: Person) -> some View {
        return VStack(alignment: .leading, spacing: 4) {
            HStack {
                Text(L("p.contactProfile.takeMode")).font(.system(size: 15))
                Spacer()
                Menu {
                    ForEach(["auto", "edits", "ask"], id: \.self) { x in
                        Button { store.act(["type": "people.set", "peer": p.id, "take_mode": x]) } label: {
                            if x == p.takeMode { Image(systemName: "checkmark") }
                            Text(People.takeModeWord(x, pick: true))
                            Text(People.takeModeNote(x))
                        }
                    }
                } label: {
                    Text(p.takeMode.map { People.takeModeWord($0) } ?? L("p.contactProfile.takeModeNone")).font(.system(size: 15)).foregroundStyle(Color.csSecondary)
                }
                .menuStyle(.borderlessButton).fixedSize()
                .accessibilityIdentifier("people.profile.takeMode")
            }
            Text(L("p.contactProfile.takeModeNote %@", p.shown)).font(.system(size: 12)).foregroundStyle(Color.csFaint)
                .fixedSize(horizontal: false, vertical: true)
        }
        .padding(.horizontal, 16).padding(.vertical, 12)
    }

    private func muteRow(_ p: Person) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack {
                Text(L("p.contactProfile.mute")).font(.system(size: 15))
                Spacer()
                Toggle(L("p.contactProfile.mute"), isOn: Binding(get: { p.muted }, set: { store.act(["type": "people.set", "peer": p.id, "muted": $0]) }))
                    .toggleStyle(.switch).tint(.csOrange).labelsHidden()
            }
            Text(L("p.contactProfile.muteNote %@", p.shown)).font(.system(size: 12)).foregroundStyle(Color.csFaint)
        }
        .padding(.horizontal, 16).padding(.vertical, 12)
    }

    private func button(_ t: String, _ what: String, red: Bool) -> some View {
        Button { withAnimation(Motion.move) { open = open == what ? nil : what } } label: {
            HStack {
                Text(t).font(.system(size: 15)).foregroundStyle(red ? Color.csDangerText : Color.csText)
                Spacer()
                RowChevron(open: open == what)
            }
            .padding(.horizontal, 16).padding(.vertical, 12).contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }
}

/// A confirmation laid out as the clone settings' own.
struct PeopleConfirm: View {
    let title: String
    let text: String
    let yes: String
    let no: String
    let done: (Bool) -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text(title).font(.system(size: 16, weight: .semibold))
            Text(text).font(.system(size: 13)).foregroundStyle(Color.csBody).fixedSize(horizontal: false, vertical: true)
            HStack(spacing: 10) {
                Spacer()
                Button(no) { done(false) }.buttonStyle(PillStyle(kind: .white, height: 34, font: 14))
                Button(yes) { done(true) }.buttonStyle(PillStyle(kind: .danger, height: 34, font: 14))
            }
        }
        .padding(16).frame(maxWidth: .infinity, alignment: .leading).cardBox(radius: 22, fill: .csDangerBg)
    }
}

/// "Report {name}" opened in place: five reasons, one of them written,
/// the last 10 messages if ticked, and blocking them at the same time.
struct PeopleReport: View {
    let store: StateStore
    let p: Person
    let close: () -> Void
    @State private var reason = ""
    @State private var words = ""
    @State private var recent = false
    @State private var block = false
    @State private var result: String?
    @State private var sending = false
    static let reasons: [(String, String)] = [
        ("harassment", "p.contactProfile.reasonHarassment"), ("scam", "p.contactProfile.reasonScam"),
        ("impersonation", "p.contactProfile.reasonImpersonation"), ("inappropriate", "p.contactProfile.reasonExplicit"),
        ("other", "p.contactProfile.reasonOther"),
    ]

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text(L("p.contactProfile.reportTitle %@", p.shown)).font(.system(size: 16, weight: .semibold))
            Text(L("p.contactProfile.reportBody %@", p.shown)).font(.system(size: 13)).foregroundStyle(Color.csSecondary)
            ForEach(Self.reasons, id: \.0) { r in
                Button { reason = r.0 } label: {
                    HStack(spacing: 8) {
                        Image(systemName: reason == r.0 ? "largecircle.fill.circle" : "circle").foregroundStyle(reason == r.0 ? Color.csOrange : Color.csFaint)
                        Text(L(r.1)).font(.system(size: 14))
                        Spacer()
                    }
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
            }
            if reason == "other" { TextField("", text: $words, axis: .vertical).lineLimit(2...5).modifier(ShortField()) }
            Toggle(L("p.contactProfile.attach"), isOn: $recent).toggleStyle(.checkbox)
            Text(L("p.contactProfile.attachNote")).font(.system(size: 12)).foregroundStyle(Color.csFaint)
            Toggle(L("p.contactProfile.alsoBlock %@", p.shown), isOn: $block).toggleStyle(.checkbox)
            if let result { Text(result).font(.system(size: 13)).foregroundStyle(result == L("p.contactProfile.reportSent") ? Color.csOkFg : Color.csRedText) }
            HStack(spacing: 10) {
                Spacer()
                Button(L("p.mac.cancel"), action: close).buttonStyle(PillStyle(kind: .gray, height: 34, font: 14)).fixedSize()
                Button(L("p.contactProfile.reportSend")) { send() }.buttonStyle(PillStyle(kind: .danger, height: 34, font: 14))
                    .disabled(reason.isEmpty || (reason == "other" && words.trimmingCharacters(in: .whitespaces).isEmpty) || sending)
            }
        }
        .padding(16).frame(maxWidth: .infinity, alignment: .leading).cardBox(radius: 22)
    }

    private func send() {
        sending = true
        let a: [String: Any] = ["type": "people.report", "peer": p.id, "reason": reason, "words": words, "recent": recent, "block": block]
        Task {
            defer { sending = false }
            guard let body = try? JSONSerialization.data(withJSONObject: a), let r = try? await store.client.action(json: body) else {
                result = L("p.contactChat.reportNet")
                return
            }
            if r["ok"] as? Bool == true {
                result = L("p.contactProfile.reportSent")
            } else {
                result = L(r["error"] as? String == "offline" ? "p.contactChat.reportNet" : "p.contactChat.reportFailed")
            }
        }
    }
}

/// Under Settings's account card: "My code" and "Blocked", each opened in place.
struct PeopleAccountRows: View {
    let store: StateStore
    @State private var open: String?
    @State private var blocked: [JSON] = []

    var body: some View {
        let s = PeopleState(store.people)
        if s.ready {
            VStack(spacing: 0) {
                row("code", L("p.mac.myCode"))
                if open == "code" { PeopleCodeCard(store: store, s: s, size: 180).padding(.horizontal, 12).padding(.bottom, 12) }
                Rectangle().fill(Color.csLine).frame(height: 1).padding(.leading, 16)
                row("blocked", L("p.mac.blocked"))
                if open == "blocked" { list.padding(.horizontal, 16).padding(.bottom, 12) }
            }
            .cardBox()
            .task(id: "\(open ?? "")|\(s.blocked)") { if open == "blocked" { await load() } }
        }
    }

    private func row(_ id: String, _ title: String) -> some View {
        Button { withAnimation(Motion.move) { open = open == id ? nil : id } } label: {
            HStack {
                Text(title).font(.system(size: 14, weight: .semibold))
                Spacer()
                RowChevron(open: open == id)
            }
            .padding(.horizontal, 16).frame(minHeight: 52).contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }

    @ViewBuilder private var list: some View {
        if blocked.isEmpty {
            Text(L("p.mac.blockedNone")).font(.system(size: 13)).foregroundStyle(Color.csSecondary).frame(maxWidth: .infinity, alignment: .leading)
        } else {
            VStack(spacing: 8) {
                ForEach(Array(blocked.enumerated()), id: \.offset) { _, b in
                    let id = b["account_id"].string ?? ""
                    let name = People.displayName(remark: nil, name: b["public_profile"]["display_name"].string, email: b["email"].string)
                    HStack {
                        PeopleFace(path: nil, name: name, email: b["email"].string, size: 32)
                        Text(name).font(.system(size: 14))
                        Spacer()
                        Button(L("p.blocked.unblock")) {
                            store.act(["type": "people.unblock", "peer": id])
                            blocked.removeAll { $0["account_id"].string == id }
                        }
                        .buttonStyle(PillStyle(kind: .white, height: 30, font: 13))
                    }
                }
            }
        }
    }

    private func load() async {
        guard let body = try? JSONSerialization.data(withJSONObject: ["type": "people.blocked"]),
              let r = try? await store.client.action(json: body),
              let data = try? JSONSerialization.data(withJSONObject: r),
              let j = try? JSONDecoder().decode(JSON.self, from: data) else { return }
        blocked = j["items"].array
    }
}

/// "Finished", "Ignored" of one person (the phone's screens/ask/ignoredScreen.tsx): a card a matter,
/// newest on top, each opening it; under the ignored, what ignoring does.
struct PeoplePast: View {
    let store: StateStore
    let route: MainRoute
    let s: PeopleState
    let peer: String
    let kind: String
    @State private var rows: [JSON] = []

    var body: some View {
        let name = s.person(peer)?.shown ?? PT("ask.someone")
        let t = AskText(now: Date().timeIntervalSince1970 * 1000, nameOf: { s.person($0)?.shown ?? PT("ask.someone") })
        ScrollView {
            VStack(alignment: .leading, spacing: 10) {
                PageBar(title: PT(kind == "done" ? "ask.in.doneHead" : "ask.in.ignoredHead"), small: name) { route.peopleSub = "profile" }
                ForEach(Array(rows.enumerated()), id: \.offset) { _, j in
                    let r = t.pastRow(j, kind: kind, name: name)
                    Button { if let id = j["ask_id"].string { route.peopleSub = "ask:" + id } } label: {
                        HStack(spacing: 10) {
                            VStack(alignment: .leading, spacing: 2) {
                                Text(r.line1).font(.system(size: 12)).foregroundStyle(Color.csSecondary).lineLimit(1)
                                Text(r.title).font(.system(size: 15, weight: .semibold)).foregroundStyle(Color.csText).lineLimit(2)
                                if !r.line3.isEmpty { Text(r.line3).font(.system(size: 12)).foregroundStyle(Color.csSecondary).lineLimit(1) }
                            }
                            Spacer(minLength: 6)
                            RowChevron()
                        }
                        .padding(.horizontal, 16).padding(.vertical, 12).frame(maxWidth: .infinity, alignment: .leading)
                        .contentShape(Rectangle()).cardBox(radius: 18)
                    }
                    .buttonStyle(.plain)
                }
                if rows.isEmpty {
                    Text(PT(kind == "done" ? "ask.in.emptyDone" : "ask.in.emptyIgnored")).font(.system(size: 15)).foregroundStyle(Color.csSecondary)
                        .frame(maxWidth: .infinity).padding(.top, 40)
                } else if kind == "ignored" {
                    Text(PT("ask.in.ignoredNote", ["name": name])).font(.system(size: 12)).foregroundStyle(Color.csSecondary)
                        .fixedSize(horizontal: false, vertical: true).padding(.horizontal, 4)
                }
            }
            .padding(.bottom, 14)
        }
        .task(id: "\(peer)|\(kind)|\(s.person(peer)?.rev ?? 0)") {
            let shot = store.people["_past"][kind]
            rows = shot.isNull ? await PeopleCall.run(store, ["type": "people.asks", "peer": peer, "which": kind])["items"].array : shot.array
        }
        .accessibilityIdentifier("people.past." + kind)
    }
}
