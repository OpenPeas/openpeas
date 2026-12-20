import AppKit
import SwiftUI

// "Contacts" in the left column: the list in the page's
// column, a person's conversation laid over it, and two columns side by side once the page is wide
// enough. What each row, card and state says is the phone's (contacts.md); how it is laid out is the
// Mac's own (white cards on the page's ground, PageBar, PillStyle).

/// The page, wide or narrow.
struct PeoplePage: View {
    let store: StateStore
    let route: MainRoute
    /// The width from which the list and the conversation sit side by side.
    static let twoColumns: CGFloat = 832
    static let listWidth: CGFloat = 380

    var body: some View {
        let s = PeopleState(store.people)
        GeometryReader { g in
            let wide = g.size.width >= Self.twoColumns && s.cover == nil && !s.contacts.isEmpty
            Group {
                if let c = s.cover {
                    PeopleCover(store: store, route: route, kind: c, s: s)
                } else if wide {
                    HStack(alignment: .top, spacing: 10) {
                        PeopleList(store: store, route: route, s: s, picked: route.peer)
                            .frame(width: Self.listWidth)
                        Group {
                            if let p = route.peer, s.person(p) != nil {
                                PeopleDeep(store: store, route: route, s: s, peer: p, wide: true)
                            } else {
                                Text(L("p.contacts.wideEmpty")).font(.system(size: 15)).foregroundStyle(Color.csSecondary)
                                    .frame(maxWidth: .infinity, maxHeight: .infinity).cardBox(radius: 22)
                            }
                        }
                        .frame(maxWidth: .infinity, maxHeight: .infinity)
                    }
                } else if let p = route.peer, s.person(p) != nil {
                    PeopleDeep(store: store, route: route, s: s, peer: p, wide: false)
                } else {
                    PeopleList(store: store, route: route, s: s, picked: nil)
                }
            }
            .frame(width: g.size.width, height: g.size.height, alignment: .topLeading)
        }
    }
}

/// A person's conversation, or what is opened from it (Files and pages), laid over it.
struct PeopleDeep: View {
    let store: StateStore
    let route: MainRoute
    let s: PeopleState
    let peer: String
    let wide: Bool
    var body: some View {
        switch route.peopleSub {
        case "profile":
            PeopleProfile(store: store, route: route, s: s, peer: peer)
        case let sub? where sub.hasPrefix("past:"):
            PeoplePast(store: store, route: route, s: s, peer: peer, kind: String(sub.dropFirst(5)))
        // A matter, its whole brief, all that went between; entrusting one.
        case let sub? where sub.hasPrefix("ask:"):
            PeopleAskPage(store: store, route: route, s: s, peer: peer, sub: String(sub.dropFirst(4)))
        case let sub? where sub == "give" || sub.hasPrefix("give:"):
            PeopleGive(store: store, route: route, s: s, peer: peer, draftId: sub.hasPrefix("give:") ? String(sub.dropFirst(5)) : nil)
        default:
            PeopleChat(store: store, route: route, s: s, peer: peer, wide: wide)
        }
    }
}

// ---------------------------------------------------------------- a round picture

/// A person's picture: their photo when there is one, else the first letter of the name, dark blue on
/// light blue as the phone's (ui/Avatar.tsx; the same everywhere: list, conversation, cards, settings).
struct PeopleFace: View {
    let path: String?
    var image: NSImage? = nil
    let name: String
    var email: String? = nil
    var size: CGFloat = 42
    var body: some View {
        Group {
            if let img = image ?? path.flatMap(NSImage.init(contentsOfFile:)) {
                Image(nsImage: img).resizable().scaledToFill()
            } else {
                Text(People.initial(name, email: email)).font(.system(size: size * 0.42, weight: .semibold))
                    .foregroundStyle(Color.csFaceFg).frame(maxWidth: .infinity, maxHeight: .infinity).background(Color.csFaceBg)
            }
        }
        .frame(width: size, height: size).clipShape(Circle())
        .accessibilityHidden(true)
    }
}

// ---------------------------------------------------------------- marks kept on this computer

/// Pinned rows and deleted chats, kept on this computer only (the phone keeps its own).
/// A deleted chat is off the list, and its earlier lines are not shown, until a newer line comes from either side.
@MainActor
@Observable
final class PeopleMarks {
    static let shared = PeopleMarks()
    /// Person → when pinned (ms).
    private(set) var pinned: [String: Double]
    /// Person → when the chat was deleted here (ms).
    private(set) var hidden: [String: Double]
    private static let pinnedKey = "couchship.people.pinned"
    private static let hiddenKey = "couchship.people.chatHidden"

    private init() {
        pinned = UserDefaults.standard.dictionary(forKey: Self.pinnedKey) as? [String: Double] ?? [:]
        hidden = UserDefaults.standard.dictionary(forKey: Self.hiddenKey) as? [String: Double] ?? [:]
    }

    func pin(_ id: String, _ on: Bool) {
        pinned[id] = on ? Date().timeIntervalSince1970 * 1000 : nil
        save()
    }

    func hide(_ id: String) {
        hidden[id] = Date().timeIntervalSince1970 * 1000
        pinned[id] = nil
        save()
    }

    func shows(_ p: Person) -> Bool {
        guard let at = hidden[p.id] else { return true }
        return p.movedAt > at
    }

    private func save() {
        UserDefaults.standard.set(pinned, forKey: Self.pinnedKey)
        UserDefaults.standard.set(hidden, forKey: Self.hiddenKey)
    }
}

// ---------------------------------------------------------------- the list

struct PeopleList: View {
    let store: StateStore
    let route: MainRoute
    let s: PeopleState
    let picked: String?
    @State private var query = ""
    /// Right-click "Delete": the confirm card above the list.
    @State private var deleting: Person?
    @FocusState private var searching: Bool
    private let marks = PeopleMarks.shared

    var body: some View {
        let shown = People.sorted(s.contacts.filter(marks.shows), pinned: marks.pinned).filter { People.matches($0, query) }
        if route.peopleFriends {
            PeopleFriends(store: store, route: route, s: s)
        } else {
            list(shown)
        }
    }

    private func list(_ shown: [Person]) -> some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 10) {
                top
                if route.peopleAdding { PeopleAddCard(store: store, route: route, s: s) }
                if !s.online { Text(L("p.contacts.offline")).font(.system(size: 13)).foregroundStyle(Color.csSecondary).padding(.horizontal, 6) }
                if s.termsNeeded { PeopleTermsLine(store: store) }
                if PeopleWakeCard.shows(store) { PeopleWakeCard(store: store, route: route) }
                ForEach(s.joins) { j in PeopleJoinCard(store: store, j: j) }
                if let p = deleting {
                    PeopleConfirm(title: L("p.mac.deleteChatTitle %@", p.shown), text: L("p.mac.deleteChatBody %@", p.shown),
                                  yes: L("p.contacts.deleteChat"), no: L("p.contactProfile.keep")) { ok in
                        withAnimation(Motion.move) { deleting = nil }
                        if ok { deleteChat(p) }
                    }
                }
                if s.contacts.isEmpty {
                    PeopleEmpty(store: store, route: route, s: s)
                } else if !shown.isEmpty {
                    VStack(spacing: 0) {
                        ForEach(Array(shown.enumerated()), id: \.element.id) { i, p in
                            if i > 0 { Rectangle().fill(Color.csLine).frame(height: 1).padding(.leading, 70) }
                            PeopleRow(store: store, route: route, p: p, picked: p.id == picked, pinned: marks.pinned[p.id] != nil,
                                      pin: { marks.pin(p.id, $0) }, delete: { withAnimation(Motion.move) { deleting = p } })
                        }
                    }
                    .padding(.vertical, 4)
                    .cardBox(radius: 22)
                }
            }
            .padding(.bottom, 14)
        }
        .scrollIndicators(.automatic)
        // ⌘F into the search; ↑ ↓ through the list.
        .background {
            Button("") { searching = true }.keyboardShortcut("f", modifiers: .command).hidden()
            Button("") { step(shown, -1) }.keyboardShortcut(.upArrow, modifiers: []).hidden().disabled(searching)
            Button("") { step(shown, 1) }.keyboardShortcut(.downArrow, modifiers: []).hidden().disabled(searching)
        }
        .accessibilityIdentifier("people.list")
    }

    private var top: some View {
        HStack(spacing: 10) {
            HStack(spacing: 8) {
                Image(systemName: "magnifyingglass").font(.system(size: 14)).foregroundStyle(Color.csFaint)
                TextField(L("p.contacts.search"), text: $query).textFieldStyle(.plain).font(.system(size: 15))
                    .focused($searching).accessibilityIdentifier("people.search")
            }
            .padding(.horizontal, 16).frame(height: 44)
            .background(Capsule().fill(Color.csCard))
            // "New friends" left of "＋" while someone asks.
            if !s.requests.isEmpty {
                Button { withAnimation(Motion.move) { route.peopleFriends = true } } label: {
                    Text(L("p.newFriends.title")).font(.system(size: 14, weight: .semibold)).foregroundStyle(Color.csText)
                        .padding(.horizontal, 14).frame(height: 36).background(Capsule().fill(Color.csCard))
                        .overlay(alignment: .topTrailing) {
                            Text(verbatim: s.requests.count > 99 ? "99+" : "\(s.requests.count)").font(.system(size: 11, weight: .bold)).foregroundStyle(.white)
                                .padding(.horizontal, 5).frame(minWidth: 18, minHeight: 18).background(Capsule().fill(Color.csRed)).offset(x: 6, y: -6)
                        }
                }
                .buttonStyle(.plain).fixedSize()
                .accessibilityLabel(L("p.newFriends.title") + "，\(s.requests.count)").accessibilityIdentifier("people.friends")
            }
            Button { withAnimation(Motion.move) { route.peopleAdding.toggle() } } label: { RoundIcon(symbol: "plus", onPage: true).scaleEffect(1.25) }
                .buttonStyle(.plain).help(L("p.contacts.add")).accessibilityLabel(L("p.contacts.add"))
                .disabled(!s.ready).frame(width: 44, height: 44)
        }
    }

    /// Off the list at once; what came before is marked read so no number is left with no row.
    private func deleteChat(_ p: Person) {
        withAnimation(Motion.move) { marks.hide(p.id) }
        if route.peer == p.id { route.closePerson() }
        guard p.unread > 0 else { return }
        Task {
            guard let body = try? JSONSerialization.data(withJSONObject: ["type": "people.thread", "peer": p.id, "limit": 60]),
                  let r = try? await store.client.action(json: body), let lines = r["lines"] as? [[String: Any]],
                  let last = lines.last(where: { ($0["who"] as? String) == "them" || ($0["who"] as? String) == "their_clone" }),
                  let id = last["id"] as? String else { return }
            store.act(["type": "people.read", "peer": p.id, "upto_msg_id": id])
        }
    }

    private func step(_ list: [Person], _ d: Int) {
        guard !list.isEmpty else { return }
        let i = list.firstIndex { $0.id == route.peer } ?? (d > 0 ? -1 : list.count)
        let j = min(max(i + d, 0), list.count - 1)
        route.openPerson(list[j].id)
    }
}

/// One person in the list (contacts.md 3.4): picture 42, name 15, time 13 grey, the last line 13;
/// the not-looked-at number yellow as the rail's.
struct PeopleRow: View {
    let store: StateStore
    let route: MainRoute
    let p: Person
    let picked: Bool
    /// Pinned on this computer (PeopleMarks): a small pin left of the time, as the tasks'.
    var pinned = false
    var pin: (Bool) -> Void = { _ in }
    var delete: () -> Void = {}
    @State private var hover = false

    var body: some View {
        let last = People.lastText(p)
        HStack(spacing: 12) {
            PeopleFace(path: p.face, name: p.shown, email: p.email, size: 42)
            VStack(alignment: .leading, spacing: 3) {
                HStack(alignment: .firstTextBaseline) {
                    Text(p.shown).font(.system(size: 15, weight: .semibold)).lineLimit(1)
                    if p.muted {
                        Image(systemName: "bell.slash").font(.system(size: 11)).foregroundStyle(Color.csFaint).accessibilityLabel(L("p.contacts.mute"))
                    }
                    Spacer(minLength: 6)
                    if pinned { PinGlyph() }
                    Text(People.rowTime(p.movedAt)).font(.system(size: 13)).foregroundStyle(Color.csFaint)
                }
                HStack(spacing: 6) {
                    Text(last.text).font(.system(size: 13)).foregroundStyle(last.gone ? Color.csFaint : Color.csSecondary).lineLimit(1)
                    Spacer(minLength: 4)
                    if p.unread > 0 {
                        Text(verbatim: p.unread > 99 ? "99+" : "\(p.unread)").font(.system(size: 12, weight: .bold)).foregroundStyle(Color.csDarkText)
                            .padding(.horizontal, 6).frame(minWidth: 20, minHeight: 20).background(Capsule().fill(Color.csYellow))
                    }
                }
            }
        }
        .padding(.horizontal, 14).padding(.vertical, 10)
        .background(RoundedRectangle(cornerRadius: 14, style: .continuous).fill(picked ? Color.csPicked : hover ? Color.csInset.opacity(0.6) : .clear).padding(.horizontal, 4))
        .contentShape(Rectangle())
        .onHover { hover = $0 }
        .onTapGesture { route.openPerson(p.id) }
        .contextMenu {
            Button(L(pinned ? "p.contacts.unpin" : "p.contacts.pin")) { pin(!pinned) }
            Button(L(p.muted ? "p.contacts.unmute" : "p.contacts.mute")) { store.act(["type": "people.set", "peer": p.id, "muted": !p.muted]) }
            Button(L("p.contacts.seeProfile")) { route.openPerson(p.id, sub: "profile") }
            Divider()
            Button(L("p.contacts.deleteChat"), role: .destructive) { delete() }
        }
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(.isButton)
        .accessibilityAction(.default) { route.openPerson(p.id) }
        .accessibilityIdentifier("people.row." + p.id)
    }
}

// ---------------------------------------------------------------- cards on top of the list

/// "Let your clone talk to people for you" while the clone sleeps here: it can be woken on
/// this computer, so the card opens the waking.
struct PeopleWakeCard: View {
    let store: StateStore
    let route: MainRoute
    static func shows(_ store: StateStore) -> Bool {
        let c = CloneState(store)
        return c.there && !c.elsewhere && !c.awake
    }
    var body: some View {
        HStack(spacing: 12) {
            VStack(alignment: .leading, spacing: 3) {
                Text(L("p.contacts.wakeTitle")).font(.system(size: 15, weight: .semibold)).foregroundStyle(.white)
                Text(L("p.mac.wakeBody")).font(.system(size: 13)).foregroundStyle(.white.opacity(0.86))
            }
            Spacer(minLength: 8)
            Button(L("p.mac.wake")) { CloneDoor.open(store, route) }.buttonStyle(PillStyle(kind: .white, height: 34, font: 14)).fixedSize()
        }
        // Dark green, white words, the same in dark mode (the phone's; a white card was too understated
        // as a clone's sign); green is the clone across these pages.
        .padding(16).frame(maxWidth: .infinity, alignment: .leading)
        .background(RoundedRectangle(cornerRadius: 22, style: .continuous).fill(Color.csCloneGreen))
    }
}

/// Someone asks to be a contact: light orange, "Decline｜Accept", Accept on the right.
struct PeopleRequestCard: View {
    let store: StateStore
    let r: PeopleRequest
    @State private var open = false
    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 12) {
                PeopleFace(path: r.face, name: r.shown, email: r.email, size: 42)
                VStack(alignment: .leading, spacing: 2) {
                    Text(L("p.contacts.requestTitle %@", r.shown)).font(.system(size: 15, weight: .semibold)).fixedSize(horizontal: false, vertical: true)
                    if let e = r.email { Text(e).font(.system(size: 13)).foregroundStyle(Color.csSecondary) }
                    if r.fromLink { Text(L("p.contacts.fromLink")).font(.system(size: 13)).foregroundStyle(Color.csSecondary) }
                }
            }
            if let n = r.note, !n.isEmpty {
                Text(verbatim: "“\(n)”").font(.system(size: 14)).foregroundStyle(Color.csBody).lineLimit(open ? nil : 3)
                    .fixedSize(horizontal: false, vertical: true).onTapGesture { open.toggle() }
            }
            HStack(spacing: 10) {
                Spacer()
                Button(L("p.contacts.decline")) { answer(false) }.buttonStyle(PillStyle(kind: .white, height: 34, font: 14))
                Button(L("p.contacts.accept")) { answer(true) }.buttonStyle(PillStyle(kind: .primary, height: 34, font: 14))
            }
        }
        .padding(16).frame(maxWidth: .infinity, alignment: .leading)
        .cardBox(radius: 22, fill: .csMild)
        .accessibilityIdentifier("people.request." + r.id)
    }
    private func answer(_ yes: Bool) { store.act(["type": "people.request", "id": r.id, "yes": yes]) }
}

/// A new device of mine wants my contacts: "Check", then the 6 digits
/// on both, "Same, allow" or "Different".
struct PeopleJoinCard: View {
    let store: StateStore
    let j: PeopleJoin
    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(L("p.deviceJoin.cardTitle %@", j.device)).font(.system(size: 15, weight: .semibold)).fixedSize(horizontal: false, vertical: true)
            if let c = j.code {
                Text(L("p.deviceJoin.same %@", j.device)).font(.system(size: 13)).foregroundStyle(Color.csSecondary)
                Text(verbatim: c).font(.system(size: 26, weight: .semibold, design: .monospaced)).kerning(4)
                Text(L("p.deviceJoin.footnote %@", j.device)).font(.system(size: 12)).foregroundStyle(Color.csFaint).fixedSize(horizontal: false, vertical: true)
            } else {
                Text(L("p.deviceJoin.cardBody")).font(.system(size: 13)).foregroundStyle(Color.csSecondary)
                Text(L("p.deviceJoin.waitCode %@", j.device)).font(.system(size: 13)).foregroundStyle(Color.csSecondary)
            }
            HStack(spacing: 10) {
                Spacer()
                Button(L("p.deviceJoin.deny")) { store.act(["type": "people.join", "id": j.id, "yes": false]) }.buttonStyle(PillStyle(kind: .white, height: 34, font: 14))
                Button(L("p.deviceJoin.allow")) { store.act(["type": "people.join", "id": j.id, "yes": true]) }.buttonStyle(PillStyle(kind: .primary, height: 34, font: 14))
                    .disabled(j.code == nil)
            }
        }
        .padding(16).frame(maxWidth: .infinity, alignment: .leading).cardBox(radius: 22, fill: .csMild)
    }
}

/// "The user agreement changed. Take a look to keep going.".
struct PeopleTermsLine: View {
    let store: StateStore
    var body: some View {
        HStack(spacing: 10) {
            Text(L("p.mac.terms")).font(.system(size: 13)).foregroundStyle(Color.csBody)
            Spacer(minLength: 6)
            Button(L("p.mac.termsLook")) { if let u = URL(string: L("p.mac.termsURL")) { NSWorkspace.shared.open(u) } }
                .buttonStyle(PillStyle(kind: .white, height: 30, font: 13))
            Button(L("p.mac.termsAgree")) { store.act(["type": "people.terms.accept"]) }.buttonStyle(PillStyle(kind: .soft, height: 30, font: 13))
        }
        .padding(.horizontal, 14).padding(.vertical, 10).cardBox(radius: 16, fill: .csMild)
    }
}

/// Nobody yet (contacts.md 3.5), centred; my code on a white card under it.
struct PeopleEmpty: View {
    let store: StateStore
    let route: MainRoute
    let s: PeopleState
    var body: some View {
        // No words: "Add contact" solid orange with room above
        // and below, then my code.
        VStack(spacing: 0) {
            Button(L("p.contacts.add")) { withAnimation(Motion.move) { route.peopleAdding = true } }
                .buttonStyle(PillStyle(kind: .primary, height: 40, font: 15)).fixedSize().disabled(!s.ready)
                .padding(.vertical, 22)
            PeopleCodeCard(store: store, s: s, size: 200).frame(maxWidth: 420)
        }
        .frame(maxWidth: .infinity)
    }
}

// ---------------------------------------------------------------- my code

/// My code: my picture, name and email on one line, its left
/// edge with the code's; the code drawn rounded; "Scan to add me as a contact"; "Save image" (a whole name
/// card, not the code alone) and "Copy link", each turning to a green tick for a moment.
struct PeopleCodeCard: View {
    let store: StateStore
    let s: PeopleState
    var size: CGFloat = 200
    @State private var saved = false
    @State private var copied = false
    @Environment(\.colorScheme) private var scheme

    var body: some View {
        let me = CloneState(store).owner
        VStack(spacing: 12) {
            HStack(spacing: 10) {
                PeopleFace(path: nil, image: CloneFace.shared.image, name: me, email: s.myEmail, size: 36)
                VStack(alignment: .leading, spacing: 1) {
                    if !me.isEmpty { Text(me).font(.system(size: 14, weight: .semibold)).lineLimit(1) }
                    if let e = s.myEmail { Text(e).font(.system(size: 12)).foregroundStyle(Color.csSecondary).lineLimit(2) }
                }
                Spacer(minLength: 0)
            }
            .frame(width: size + (scheme == .dark ? 24 : 0))
            if let u = s.codeURL {
                RoundQR(text: u, side: size)
                    .padding(scheme == .dark ? 12 : 0)
                    .background(RoundedRectangle(cornerRadius: 16, style: .continuous).fill(scheme == .dark ? Color.white : .clear))
                    .accessibilityElement().accessibilityLabel(L("p.myCode.row"))
                Text(L("p.contacts.myCodeCard")).font(.system(size: 13)).foregroundStyle(Color.csSecondary)
                    .multilineTextAlignment(.center).fixedSize(horizontal: false, vertical: true)
                HStack(spacing: 10) {
                    Button { if QRImage.save(u, name: me, email: s.myEmail ?? "", face: CloneFace.shared.image) { flash($saved) } } label: {
                        done(saved, L(saved ? "p.myCode.saved" : "p.myCode.save"))
                    }
                    .buttonStyle(PillStyle(kind: .gray, height: 34, font: 14))
                    Button {
                        NSPasteboard.general.clearContents()
                        NSPasteboard.general.setString(QRImage.link(u), forType: .string)
                        flash($copied)
                    } label: { done(copied, L(copied ? "p.myCode.copied" : "p.myCode.copy")) }
                    .buttonStyle(PillStyle(kind: .gray, height: 34, font: 14))
                }
                .frame(width: size + (scheme == .dark ? 24 : 0))
            } else {
                Text(L("p.contacts.noCode")).font(.system(size: 13)).foregroundStyle(Color.csSecondary)
                    .frame(width: size, height: size).background(RoundedRectangle(cornerRadius: 16, style: .continuous).fill(Color.csInset))
            }
        }
        .padding(18).frame(maxWidth: .infinity).cardBox(radius: 22)
        .onAppear { CloneFace.shared.load(store) }
        .accessibilityIdentifier("people.code")
    }

    private func done(_ on: Bool, _ word: String) -> some View {
        HStack(spacing: 5) {
            if on { Image(systemName: "checkmark").font(.system(size: 12, weight: .bold)).foregroundStyle(Color.csOkFg) }
            Text(word).lineLimit(1)
        }
        .frame(maxWidth: .infinity)
    }

    private func flash(_ b: Binding<Bool>) {
        withAnimation(Motion.move) { b.wrappedValue = true }
        DispatchQueue.main.asyncAfter(deadline: .now() + 1.6) { withAnimation(Motion.move) { b.wrappedValue = false } }
    }
}

/// The code drawn the phone's way (ui/QrCode.tsx `roundQr`): touching blocks joined, lone ones round,
/// the three eyes as rounded rings. Not one dark or light module moves, so it scans the same.
struct RoundQR: View {
    let text: String
    let side: CGFloat
    var ink: Color = .csDarkText
    var body: some View {
        let m = QRImage.modules(text)
        Canvas { ctx, size in
            guard !m.isEmpty else { return }
            let (body, eyes) = QRImage.paths(m, side: size.width)
            ctx.fill(body, with: .color(ink))
            ctx.fill(eyes, with: .color(ink), style: FillStyle(eoFill: true))
        }
        .frame(width: side, height: side)
    }
}

/// A QR code drawn here (CoreImage), and a name card with it kept where the person picks.
enum QRImage {
    /// The dark modules, row by row, without the quiet zone.
    static func modules(_ text: String) -> [[Bool]] {
        guard let f = CIFilter(name: "CIQRCodeGenerator") else { return [] }
        f.setValue(Data(text.utf8), forKey: "inputMessage")
        f.setValue("M", forKey: "inputCorrectionLevel")
        guard let out = f.outputImage, let cg = CIContext().createCGImage(out, from: out.extent) else { return [] }
        let w = cg.width, h = cg.height
        var px = [UInt8](repeating: 255, count: w * h)
        guard let c = CGContext(data: &px, width: w, height: h, bitsPerComponent: 8, bytesPerRow: w,
                                space: CGColorSpaceCreateDeviceGray(), bitmapInfo: CGImageAlphaInfo.none.rawValue) else { return [] }
        c.draw(cg, in: CGRect(x: 0, y: 0, width: w, height: h))
        // The finder patterns sit in three corners, so the dark pixels' box is the symbol.
        var r0 = h, r1 = -1, c0 = w, c1 = -1
        for r in 0..<h { for k in 0..<w where px[r * w + k] < 128 { r0 = min(r0, r); r1 = max(r1, r); c0 = min(c0, k); c1 = max(c1, k) } }
        guard r1 >= r0, c1 >= c0 else { return [] }
        return (r0...r1).map { r in (c0...c1).map { k in px[r * w + k] < 128 } }
    }

    static func paths(_ m: [[Bool]], side: CGFloat, at o: CGPoint = .zero) -> (Path, Path) {
        let n = m.count, u = side / CGFloat(n)
        func eye(_ r: Int, _ c: Int) -> Bool { (r < 7 && (c < 7 || c >= n - 7)) || (r >= n - 7 && c < 7) }
        func on(_ r: Int, _ c: Int) -> Bool { r >= 0 && c >= 0 && r < n && c < n && m[r][c] && !eye(r, c) }
        var body = Path()
        for r in 0..<n {
            for c in 0..<n where on(r, c) {
                let q = { (a: Bool, b: Bool) -> CGFloat in (a || b ? 0 : 0.5) * u }
                let (up, right, down, left) = (on(r - 1, c), on(r, c + 1), on(r + 1, c), on(r, c - 1))
                body.addPath(Path(roundedRect: CGRect(x: o.x + CGFloat(c) * u, y: o.y + CGFloat(r) * u, width: u, height: u),
                                  cornerRadii: RectangleCornerRadii(topLeading: q(up, left), bottomLeading: q(down, left),
                                                                    bottomTrailing: q(down, right), topTrailing: q(up, right))))
            }
        }
        var eyes = Path()
        for (r, c) in [(0, 0), (0, n - 7), (n - 7, 0)] {
            for (k, w, rad) in [(0, 7, 2.2), (1, 5, 1.4), (2, 3, 1.0)] as [(Int, Int, CGFloat)] {
                eyes.addPath(Path(roundedRect: CGRect(x: o.x + CGFloat(c + k) * u, y: o.y + CGFloat(r + k) * u, width: CGFloat(w) * u, height: CGFloat(w) * u),
                                  cornerRadius: rad * u, style: .continuous))
            }
        }
        return (body, eyes)
    }

    /// What "Copy link" copies: the clone's page when there is one (without the code behind #, as the
    /// phone's `myLink`), else the app link.
    static func link(_ url: String) -> String {
        url.hasPrefix("https://") ? String(url.split(separator: "#", maxSplits: 1).first ?? Substring(url)) : url
    }

    /// The name card (the phone's `Picture`): 3:4, a white card on the light ground, always light.
    @MainActor static func card(_ text: String, name: String, email: String, face: NSImage?) -> NSImage? {
        let v = NameCard(text: text, name: name, email: email, face: face).environment(\.colorScheme, .light)
        let r = ImageRenderer(content: v)
        r.scale = 2
        return r.nsImage
    }

    /// Kept where the person picks; true when it was written.
    @MainActor static func save(_ text: String, name: String, email: String, face: NSImage?) -> Bool {
        guard let img = card(text, name: name, email: email, face: face), let tiff = img.tiffRepresentation,
              let png = NSBitmapImageRep(data: tiff)?.representation(using: .png, properties: [:]) else { return false }
        let p = NSSavePanel()
        p.nameFieldStringValue = "OpenPeas.png"
        p.allowedContentTypes = [.png]
        p.directoryURL = FileManager.default.urls(for: .downloadsDirectory, in: .userDomainMask).first
        guard p.runModal() == .OK, let u = p.url else { return false }
        return (try? png.write(to: u)) != nil
    }
}

/// The picture "Save image" keeps (360 × 480 points, drawn at 2×).
struct NameCard: View {
    let text: String
    let name: String
    let email: String
    let face: NSImage?
    var body: some View {
        ZStack(alignment: .top) {
            Color(red: 0xF6 / 255, green: 0xF3 / 255, blue: 0xEE / 255)
            VStack(spacing: 8) {
                PeopleFace(path: nil, image: face, name: name, email: email, size: 48)
                    .padding(4).background(Circle().fill(Color.white)).padding(.top, -28)
                Text(name).font(.system(size: 18, weight: .bold)).foregroundStyle(Color.csDarkText).lineLimit(1)
                Text(email).font(.system(size: 12)).foregroundStyle(Color(red: 0x6E / 255, green: 0x6B / 255, blue: 0x65 / 255)).lineLimit(1)
                RoundQR(text: text, side: 206).padding(.top, 14)
                Text(L("p.contacts.myCodeCard")).font(.system(size: 13)).foregroundStyle(Color.csDarkText).padding(.top, 14)
            }
            .padding(.horizontal, 20).padding(.bottom, 30)
            .frame(width: 312)
            .background(RoundedRectangle(cornerRadius: 24, style: .continuous).fill(Color.white))
            .padding(.top, 66)
        }
        .frame(width: 360, height: 480)
    }
}

/// "New friends" laid over the list's column: one card a request,
/// answered on the card; "No new requests" once none is left. Back at the top left.
struct PeopleFriends: View {
    let store: StateStore
    let route: MainRoute
    let s: PeopleState
    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 10) {
                PageBar(title: L("p.newFriends.title")) { withAnimation(Motion.move) { route.peopleFriends = false } }
                ForEach(People.sortedRequests(s.requests)) { r in PeopleRequestCard(store: store, r: r) }
                if s.requests.isEmpty {
                    Text(L("p.newFriends.none")).font(.system(size: 15)).foregroundStyle(Color.csSecondary)
                        .frame(maxWidth: .infinity).padding(.vertical, 60)
                }
            }
            .padding(.bottom, 14)
        }
        .accessibilityIdentifier("people.friends.page")
    }
}

// ---------------------------------------------------------------- adding someone

/// "Enter their email" opened in place at the top of the list.
struct PeopleAddCard: View {
    let store: StateStore
    let route: MainRoute
    let s: PeopleState
    @State private var email = ""
    @State private var problem: String?
    @State private var sent = false
    @State private var code = false
    @FocusState private var typing: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            if sent {
                HStack(spacing: 8) {
                    Image(systemName: "checkmark.circle.fill").foregroundStyle(Color.csGreen).font(.system(size: 20))
                    Text(L("p.contactAdd.sentTitle")).font(.system(size: 16, weight: .semibold))
                }
                Text(L("p.contactAdd.sentBody")).font(.system(size: 13)).foregroundStyle(Color.csSecondary)
                HStack { Spacer(); Button(L("p.contactAdd.ok")) { close() }.buttonStyle(PillStyle(kind: .soft, height: 34, font: 14)) }
            } else if !s.named {
                Text(L("p.mac.nameFirst")).font(.system(size: 14)).foregroundStyle(Color.csBody)
                HStack {
                    Spacer()
                    Button(L("p.contactAdd.ok")) { close() }.buttonStyle(PillStyle(kind: .white, height: 34, font: 14))
                    Button(L("p.mac.goName")) { close(); route.go("settings") }.buttonStyle(PillStyle(kind: .soft, height: 34, font: 14))
                }
            } else {
                Text(L("p.contactAdd.byEmail")).font(.system(size: 15, weight: .semibold))
                TextField(L("p.contactAdd.emailLabel"), text: $email).modifier(ShortField(bad: problem != nil))
                    .focused($typing).onSubmit(send).accessibilityIdentifier("people.add.email")
                if let problem {
                    Text(problem).font(.system(size: 13)).foregroundStyle(Color.csRedText)
                } else {
                    Text(L("p.contactAdd.emailNote")).font(.system(size: 13)).foregroundStyle(Color.csSecondary)
                }
                if s.termsNeeded { PeopleTermsLine(store: store) }
                HStack(spacing: 10) {
                    Spacer()
                    Button(L("p.mac.cancel")) { close() }.buttonStyle(PillStyle(kind: .gray, height: 34, font: 14)).fixedSize()
                    Button(L("p.contactAdd.send")) { send() }.buttonStyle(PillStyle(kind: .primary, height: 34, font: 14)).fixedSize()
                        .disabled(email.trimmingCharacters(in: .whitespaces).isEmpty || s.termsNeeded)
                }
                // "My QR code" as a row that shows it can be clicked (the phone's AddContact): my picture,
                // my email under it, an arrow; opens the code in place.
                Button { withAnimation(Motion.move) { code.toggle() } } label: {
                    HStack(spacing: 10) {
                        PeopleFace(path: nil, image: CloneFace.shared.image, name: CloneState(store).owner, email: s.myEmail, size: 32)
                        VStack(alignment: .leading, spacing: 1) {
                            Text(L("p.myCode.row")).font(.system(size: 14, weight: .semibold)).foregroundStyle(Color.csText)
                            if let e = s.myEmail { Text(e).font(.system(size: 12)).foregroundStyle(Color.csSecondary).lineLimit(1) }
                        }
                        Spacer(minLength: 6)
                        RowChevron(open: code)
                    }
                    .padding(.horizontal, 12).padding(.vertical, 8).contentShape(Rectangle())
                    .background(RoundedRectangle(cornerRadius: 14, style: .continuous).fill(Color.csInset))
                }
                .buttonStyle(.plain).padding(.top, 4).accessibilityIdentifier("people.add.code")
                if code { PeopleCodeCard(store: store, s: s, size: 180) }
            }
        }
        .padding(16).frame(maxWidth: .infinity, alignment: .leading).cardBox(radius: 22)
        .onAppear { typing = true }
    }

    private func send() {
        let blockedEmails: [String] = []
        switch People.checkAdd(email, me: s.myEmail, contacts: s.contacts, blockedEmails: blockedEmails) {
        case .no(let why, let who): problem = People.addProblem(why, who)
        case .ok(let e):
            problem = nil
            store.act(["type": "people.add", "email": e])
            withAnimation(Motion.move) { sent = true }
        }
    }

    private func close() {
        withAnimation(Motion.move) { route.peopleAdding = false }
        email = ""
        sent = false
        problem = nil
    }
}

// ---------------------------------------------------------------- the page in place of the list

/// No phone yet, the contacts still coming from it, a new device waiting, an old server
///.
struct PeopleCover: View {
    let store: StateStore
    let route: MainRoute
    let kind: String
    let s: PeopleState
    var body: some View {
        VStack(spacing: 14) {
            switch kind {
            case "no_phone":
                Text(L("p.mac.noPhoneTitle")).font(.system(size: 20, weight: .bold)).multilineTextAlignment(.center).fixedSize(horizontal: false, vertical: true)
                VStack(spacing: 4) {
                    Text(L("p.mac.noPhone1")).fixedSize(horizontal: false, vertical: true)
                    Text(L("p.mac.noPhone2")).fixedSize(horizontal: false, vertical: true)
                }
                .font(.system(size: 14)).foregroundStyle(Color.csSecondary).multilineTextAlignment(.center)
                Button(L("p.mac.connect")) { route.go("phone") }.buttonStyle(PillStyle(kind: .primary, height: 40, font: 15)).fixedSize()
                    .accessibilityIdentifier("people.connect")
            case "joining":
                let other = L("p.deviceJoin.otherDevice")
                if let c = s.joinCode {
                    Text(verbatim: c).font(.system(size: 30, weight: .semibold, design: .monospaced)).kerning(6)
                    Text(L("p.deviceJoin.newCode %@", other)).font(.system(size: 14)).foregroundStyle(Color.csSecondary).multilineTextAlignment(.center)
                } else {
                    Text(L("p.deviceJoin.newWait %@", other)).font(.system(size: 14)).foregroundStyle(Color.csSecondary).multilineTextAlignment(.center)
                }
                Button(L("p.mac.joinAgain")) { store.act(["type": "people.join.retry"]) }.buttonStyle(PillStyle(kind: .white, height: 34, font: 14))
            case "old":
                Text(L("p.contacts.serverOldTitle")).font(.system(size: 15)).foregroundStyle(Color.csSecondary).multilineTextAlignment(.center)
            default:
                ProgressView().controlSize(.small)
                Text(L("p.mac.fetching")).font(.system(size: 14)).foregroundStyle(Color.csSecondary).multilineTextAlignment(.center)
            }
        }
        .padding(30).frame(maxWidth: 460).frame(maxWidth: .infinity, maxHeight: .infinity)
        .cardBox(radius: 22)
        .accessibilityIdentifier("people.cover." + kind)
    }
}
