// The "Phones" page: its own place in the rail above Settings since 2026-12-08 (it was Settings › Phones & computers).
// Not connected: one question, then one code. Connected: whether the phones reach it, the phones, this computer.
// Taken off a phone or the account deleted: one line and "Reconnect phone".

import AppKit
import SwiftUI

/// The first-run and phone-page screens that put a code up: the core is at the code step (`APD2` is passed on by itself).
enum PhoneSteps {
    static let codeScreens: Set<String> = ["APD2", "APD3", "APDA"]
    static let pageScreens: Set<String> = ["APD2", "APD3", "APDA", "APD4"]

    /// The main window keeps its rail and shows these on the "Phones" page instead of the first-run card: started from the
    /// main window (`phoneLater`, or "Reconnect phone" there), and taken off the account.
    static func onPage(screen: String, phoneLater: Bool, page: String) -> Bool {
        screen == "APDM6" || (pageScreens.contains(screen) && (phoneLater || page == "phone"))
    }

    /// The rail's dot: no phone, or the phones can't reach this computer.
    static func dot(_ p: PairingState, relayUp: Bool, screen: String) -> Bool {
        p.noPhone || p.disabled || screen == "APDM6" || (!p.phones.isEmpty && !relayUp)
    }

    /// "Done" after the scan: the background starts over once right after it (to reach the phone), so it is sent again
    /// until it is taken, as the first run's "Start using" does.
    @MainActor static func finish(_ store: StateStore) async {
        guard let body = try? JSONSerialization.data(withJSONObject: ["type": "finishJoin"]) else { return }
        for _ in 0..<40 {
            if (try? await store.client.action(json: body)) != nil { return }
            try? await Task.sleep(for: .milliseconds(500))
        }
    }

    /// Where the code for "Not yet" goes: the website's download page, on the new domain.
    static let download = "https://openpeas.com/download"
}

/// "Is CouchShip installed on your phone?", then the code to connect or the website's code to get the app. One thing a screen; the
/// answer is remembered, so who said "Yes" once gets the code straight away.
struct PhoneConnectFlow: View {
    let store: StateStore
    let p: PairingState
    let screen: String
    @AppStorage("couchship.phone.hasApp") private var hasApp = false
    @State private var step: Step? = Arg.value("-CouchShipPhoneStep").flatMap(Step.init(rawValue:))   // screenshots
    @State private var ownServer = false

    enum Step: String { case ask, code, get }

    private var now: Step { step ?? (hasApp ? .code : .ask) }

    var body: some View {
        VStack(spacing: 0) {
            Spacer(minLength: 24)
            Group {
                switch now {
                case .ask: ask
                case .code: code
                case .get: get
                }
            }
            .frame(maxWidth: .infinity)
            .transition(.opacity)
            Spacer(minLength: 24)
            bottom
        }
        .animation(Motion.move, value: now)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }

    private func title(_ t: String) -> some View {
        Text(t).font(.system(size: 24, weight: .bold)).multilineTextAlignment(.center).lineSpacing(3)
            .fixedSize(horizontal: false, vertical: true)
    }

    private var ask: some View {
        VStack(spacing: 24) {
            title(L("phone.ask"))
            HStack(spacing: 12) {
                Button(L("phone.yes")) { hasApp = true; step = .code }
                    .buttonStyle(PillStyle(kind: .primary, height: 54, font: 16)).frame(width: 150)
                Button(L("phone.no")) { hasApp = false; step = .get }
                    .buttonStyle(PillStyle(kind: .gray, height: 54, font: 16)).frame(width: 150)
            }
        }
    }

    private var code: some View {
        VStack(spacing: 24) {
            title(L("phone.scanTitle"))
            codeBox
            if ownServer { ServerBox(store: store) { ownServer = false }.frame(maxWidth: 400) }
        }
    }

    private var get: some View {
        VStack(spacing: 24) {
            title(L("phone.getTitle"))
            qrFrame { QRView(text: PhoneSteps.download, size: 240) }
            Button(L("phone.installed")) { hasApp = true; step = .code }
                .buttonStyle(PillStyle(kind: .primary, height: 52, font: 16)).frame(width: 180)
        }
    }

    private func qrFrame<V: View>(@ViewBuilder _ v: () -> V) -> some View { PhoneCode.frame(v) }

    private var codeBox: some View { PhoneCode(store: store, p: p, scanned: screen == "APD4") }

    @ViewBuilder private var bottom: some View {
        HStack(spacing: 12) {
            switch now {
            case .ask:
                Spacer()
            case .code:
                link(L("phone.backNoApp")) { hasApp = false; step = .get }
                Spacer()
                if !ownServer && screen != "APD4" {
                    link(L("apd3.ownServer"), soft: true) { ownServer = true }
                }
            case .get:
                link(L("phone.back")) { step = .ask }
                Spacer()
            }
        }
        .padding(.horizontal, 24).padding(.bottom, 20)
        .frame(minHeight: 20)
    }

    private func link(_ t: String, soft: Bool = false, _ go: @escaping () -> Void) -> some View {
        Button(t, action: go).buttonStyle(.plain).font(.system(size: 14))
            .foregroundStyle(soft ? Color.csFaint : Color.csSecondary)
    }
}

/// The code to connect and its states: being made, the server out of reach, up, scanned and connecting. On the "Phones" page and in the
/// first run (FirstRun.swift).
struct PhoneCode: View {
    let store: StateStore
    let p: PairingState
    let scanned: Bool

    static func frame<V: View>(@ViewBuilder _ v: () -> V) -> some View {
        v().padding(12)
            .background(RoundedRectangle(cornerRadius: 18, style: .continuous).fill(Color.white))
            .overlay(RoundedRectangle(cornerRadius: 18, style: .continuous).strokeBorder(Color.csLine, lineWidth: 1))
    }

    var body: some View {
        Self.frame {
            if let link = p.codeLink {
                QRView(text: link, size: 240).opacity(scanned ? 0.15 : 1)
                    .overlay {
                        if scanned {
                            VStack(spacing: 10) {
                                Image(systemName: "checkmark.circle.fill").font(.system(size: 44)).foregroundStyle(Color.csGreen)
                                Text(L("phone.scanned %@", p.joinedPhone.isEmpty ? L("rail.phone") : p.joinedPhone))
                                    .font(.system(size: 14, weight: .semibold)).multilineTextAlignment(.center)
                                    .fixedSize(horizontal: false, vertical: true)
                            }
                            .padding(16)
                        }
                    }
            } else {
                RoundedRectangle(cornerRadius: 12, style: .continuous).fill(Color.csInset).frame(width: 240, height: 240)
                    .overlay {
                        if p.codeError != nil {
                            VStack(spacing: 12) {
                                Text(L("apd3.noCode")).font(.system(size: 13)).multilineTextAlignment(.center)
                                    .fixedSize(horizontal: false, vertical: true)
                                Button(L("apd3.retry")) { store.act(["type": "goStep", "step": 3]) }
                                    .buttonStyle(PillStyle(kind: .white, height: 30, font: 13)).fixedSize()
                            }
                            .padding(18)
                        } else {
                            // No spinner: the words say it.
                            Text(L("phone.making")).font(.system(size: 13)).foregroundStyle(Color.csSecondary)
                        }
                    }
            }
        }
        .animation(Motion.move, value: scanned)
    }
}

/// Using a server of one's own (APD3b, APD3c): before the code is made, where it says "Use my own server…".
struct ServerBox: View {
    let store: StateStore
    let close: () -> Void
    @State private var text = ""
    @State private var bad = false

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(L("apd3b.title")).font(.system(size: 14, weight: .bold))
            TextField("https://", text: $text).modifier(ShortField(bad: bad))
            if bad { Text(L("apd3c.bad")).font(.system(size: 12)).foregroundStyle(Color.csRedText) }
            Text(L("apd3b.small")).font(.system(size: 12)).foregroundStyle(Color.csSecondary).fixedSize(horizontal: false, vertical: true)
            HStack {
                Spacer()
                Button(L("bar.cancel")) { close() }.buttonStyle(PillStyle(kind: .white, height: 32, font: 13)).fixedSize()
                Button(L("apd3b.use")) { use() }.buttonStyle(PillStyle(kind: text.isEmpty ? .disabled : .primary, height: 32, font: 13)).fixedSize()
                    .disabled(text.isEmpty)
            }
        }
        .padding(14).background(RoundedRectangle(cornerRadius: 14, style: .continuous).fill(Color.csInset))
    }

    private func use() {
        Task {
            let check = try? JSONSerialization.data(withJSONObject: ["type": "checkServer", "url": text])
            let r = try? await store.client.action(json: check ?? Data())
            let ok = ((r?["result"] as? [String: Any])?["ok"] as? Bool) ?? false
            bad = !ok
            if ok {
                store.act(["type": "useServer", "url": text])
                close()
            }
        }
    }
}

/// The page itself.
struct PhonePage: View {
    let store: StateStore
    let route: MainRoute

    var body: some View {
        let s = store.view([.shell, .setup, .computer])
        let p = PairingState(s.setup)
        Group {
            if s.screen == "APDM6" {
                removed
            } else if p.noPhone || PhoneSteps.pageScreens.contains(s.screen) {
                PhoneConnectFlow(store: store, p: p, screen: s.screen)
                    .cardBox(radius: 24)
            } else {
                PhoneList(store: store, route: route, p: p, relay: s.mini.computer.relay,
                          trouble: StatusTrouble.of(s.banners, coreDown: store.link == .down))
            }
        }
        .onAppear { start() }
        .onDisappear {
            Self.stop(store)
            route.wakeNext = false
        }
        // Someone else's start (the app menu, the mini window) or a code step to pass on.
        .onChange(of: s.screen) { _, _ in start() }
        // Asleep or locked, the code is put away; back, a new one comes by itself.
        .onReceive(NSWorkspace.shared.notificationCenter.publisher(for: NSWorkspace.screensDidSleepNotification)) { _ in Self.stop(store) }
        .onReceive(NSWorkspace.shared.notificationCenter.publisher(for: NSWorkspace.sessionDidResignActiveNotification)) { _ in Self.stop(store) }
        .onReceive(NSWorkspace.shared.notificationCenter.publisher(for: NSWorkspace.screensDidWakeNotification)) { _ in start() }
        .onReceive(NSWorkspace.shared.notificationCenter.publisher(for: NSWorkspace.sessionDidBecomeActiveNotification)) { _ in start() }
    }

    /// Open with no phone: the code is made at once, no click. `APD2` goes straight on to the code, as in the first run.
    private func start() {
        let s = store.ui
        let p = PairingState(s.setup)
        if s.screen == "APD2" {
            store.act(["type": "goStep", "step": 3])
        } else if p.noPhone && s.screen == "mini" {
            store.act(["type": "connectPhone"])
        }
    }

    /// Off the page (or asleep): no code left up, the computer used without a phone as before.
    static func stop(_ store: StateStore) {
        if PhoneSteps.codeScreens.contains(store.ui.screen) { store.act(["type": "phoneLater"]) }
    }

    private var removed: some View {
        VStack(spacing: 24) {
            Text(L("phone.removedTitle")).font(.system(size: 24, weight: .bold)).multilineTextAlignment(.center)
            Text(L("phone.removedBody")).font(.system(size: 15)).foregroundStyle(Color.csBody).multilineTextAlignment(.center)
                .lineSpacing(3).fixedSize(horizontal: false, vertical: true)
            Button(L("apdm6.relink")) { store.act(["type": "relink"]) }
                .buttonStyle(PillStyle(kind: .primary, height: 52, font: 16)).frame(width: 180)
        }
        .padding(24)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .cardBox(radius: 24)
    }
}

/// Connected. Whether the phones reach this computer on top, the phones (with "Add a phone"), this computer, the
/// other computers, "Disconnect this computer". A phone or a computer opens its own screen (APDM2), as in Settings before.
struct PhoneList: View {
    let store: StateStore
    let route: MainRoute
    let p: PairingState
    let relay: Relay?
    let trouble: StatusTrouble?
    @State private var open: String?
    @State private var renaming: String?
    @State private var name = ""
    @State private var confirm: String?
    @State private var adding: Adding? = Arg.value("-CouchShipPhoneAdding").flatMap(Adding.init(rawValue:))   // screenshots

    enum Adding: String { case how, get }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 0) {
                if let id = open, let d = p.devices.first(where: { $0.id == id }) {
                    deviceDetail(d)
                } else {
                    list
                }
            }
            .padding(.bottom, 12)
        }
        .overlay { if let c = confirm { confirmSheet(c) } }
        // A new phone in the list: the "Add a phone" block has done its job.
        .onChange(of: p.phones.count) { old, new in if new > old { withAnimation(Motion.move) { adding = nil } } }
        .animation(Motion.move, value: adding)
        .animation(Motion.move, value: route.phoneJoined)
    }

    @ViewBuilder private var list: some View {
        if let phone = route.phoneJoined {
            HStack(spacing: 10) {
                Image(systemName: "checkmark").font(.system(size: 15, weight: .bold))
                Text(L("phone.joined %@", phone)).font(.system(size: 14)).fixedSize(horizontal: false, vertical: true)
            }
            .foregroundStyle(Color.csOkFg)
            .padding(.horizontal, 18).padding(.vertical, 13).frame(maxWidth: .infinity, alignment: .leading)
            .background(RoundedRectangle(cornerRadius: 16, style: .continuous).fill(Color.csOkBg))
            .padding(.bottom, 10)
            .transition(.opacity)
            .task(id: phone) {
                try? await Task.sleep(for: .seconds(6))
                if route.phoneJoined == phone { route.phoneJoined = nil }
            }
        }
        status
        header(L("dev.phones")) {
            if adding == nil {
                Button(L("phone.add")) { adding = .how }.buttonStyle(PillStyle(kind: .white, height: 30, font: 13, hPad: 12)).fixedSize()
            }
        }
        card {
            if let adding { addBlock(adding) }
            ForEach(p.phones) { d in
                deviceRow(d, sub: d.access != "active" ? PairText.lastSeen(d.lastSeen) + "  " + PairText.access(d.access) : PairText.lastSeen(d.lastSeen),
                          green: d.access == "active" && PairText.lastSeen(d.lastSeen) == L("dev.onlineNow"))
                if d.id != p.phones.last?.id { line }
            }
        }
        header(L("dev.thisPc")) { EmptyView() }
        card {
            nameRow(p.selfId ?? "", p.computerName, L("dev.pcName"))
            if let email = p.accountEmail {
                line
                SetRow(title: email, note: L("dev.account")) { EmptyView() }
            }
            line
            SetRow(title: p.serverName, note: L("dev.server")) {
                Button(L("dev.changeServer")) { confirm = "server" }.buttonStyle(PillStyle(kind: .gray, height: 30, font: 13)).fixedSize()
            }
            line
            SetRow(title: L("dev.requireApproval"), note: L("dev.requireApprovalSmall")) {
                Toggle(L("dev.requireApproval"), isOn: Binding(get: { p.requireApproval }, set: { store.act(["type": "setRequireApproval", "on": $0]) }))
                    .labelsHidden().toggleStyle(.switch).tint(Color.csGreen)
            }
        }
        if !p.otherPcs.isEmpty {
            header(L("dev.otherPcs")) { EmptyView() }
            card {
                ForEach(p.otherPcs) { d in
                    deviceRow(d, sub: PairText.lastSeen(d.lastSeen), green: false)
                    if d.id != p.otherPcs.last?.id { line }
                }
            }
        }
        Text(L("phone.foot %lld %lld", p.pcCount, p.phones.count)).font(.system(size: 13)).foregroundStyle(Color.csSecondary)
            .fixedSize(horizontal: false, vertical: true).padding(.horizontal, 4).padding(.top, 12)
        Button(L("dev.disconnect")) { confirm = "disconnect" }.buttonStyle(PillStyle(kind: .danger, height: 36, font: 14)).fixedSize()
            .padding(.top, 12)
    }

    /// The top line: green while the phones reach it, else what is wrong, in the status card's words.
    private var status: some View {
        let up = relay?.up ?? true
        let since = (relay?.since ?? 0) > 0 ? Date(timeIntervalSince1970: (relay?.since ?? 0) / 1000) : nil
        let dot: StatusDot = trouble?.dot ?? (up ? .green : .red)
        let text = trouble?.text ?? (up ? L("mini.phoneOk") : since.map { L("phone.downSince %@", TimeText.time($0)) } ?? L("phone.down"))
        return HStack(alignment: .firstTextBaseline, spacing: 10) {
            Dot(c: dot, size: 10).alignmentGuide(.firstTextBaseline) { d in d[.bottom] - 1 }
            VStack(alignment: .leading, spacing: 3) {
                Text(text).font(.system(size: 15, weight: .semibold))
                    .foregroundStyle(dot == .red ? Color.csRedText : Color.csText).fixedSize(horizontal: false, vertical: true)
                if trouble == nil && !up {
                    Text(L("phone.downSmall")).font(.system(size: 13)).foregroundStyle(Color.csSecondary).fixedSize(horizontal: false, vertical: true)
                }
            }
            Spacer(minLength: 8)
            if trouble == nil && up {
                Text(L("phone.count %lld", p.phones.count)).font(.system(size: 13)).foregroundStyle(Color.csSecondary).fixedSize()
            }
        }
        .padding(.horizontal, 18).padding(.vertical, 14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .cardBox(radius: 18)
    }

    /// No code here, one line says how to add one: signing in on the new phone is how it joins; its app is the
    /// website's code away.
    @ViewBuilder private func addBlock(_ a: Adding) -> some View {
        VStack(spacing: 16) {
            switch a {
            case .how:
                Text(p.accountEmail.map { L("phone.addHow %@", $0) } ?? L("phone.addHowNoEmail"))
                    .font(.system(size: 15, weight: .semibold)).multilineTextAlignment(.center).lineSpacing(2)
                    .fixedSize(horizontal: false, vertical: true)
                HStack(spacing: 24) {
                    smallLink(L("phone.notInstalled")) { adding = .get }
                    smallLink(L("phone.collapse")) { adding = nil }
                }
            case .get:
                Text(L("phone.getLine")).font(.system(size: 15, weight: .semibold)).multilineTextAlignment(.center)
                    .fixedSize(horizontal: false, vertical: true)
                QRView(text: PhoneSteps.download, size: 180).padding(10)
                    .background(RoundedRectangle(cornerRadius: 14, style: .continuous).fill(Color.white))
                HStack(spacing: 24) {
                    smallLink(L("phone.back")) { adding = .how }
                    smallLink(L("phone.collapse")) { adding = nil }
                }
            }
        }
        .padding(.horizontal, 16).padding(.vertical, 20)
        .frame(maxWidth: .infinity)
        .background(RoundedRectangle(cornerRadius: 16, style: .continuous).fill(Color.csInset))
        .padding(10)
        .transition(.opacity)
    }

    private func smallLink(_ t: String, _ go: @escaping () -> Void) -> some View {
        Button(t, action: go).buttonStyle(.plain).font(.system(size: 14)).foregroundStyle(Color.csSecondary)
    }

    private func header<V: View>(_ t: String, @ViewBuilder _ right: () -> V) -> some View {
        HStack {
            Text(t).font(.system(size: 13, weight: .semibold)).foregroundStyle(Color.csSecondary).accessibilityAddTraits(.isHeader)
            Spacer()
            right()
        }
        .padding(.horizontal, 4).padding(.top, 20).padding(.bottom, 8).frame(minHeight: 30)
    }

    private func card<V: View>(@ViewBuilder _ v: () -> V) -> some View {
        VStack(spacing: 0) { v() }
            .frame(maxWidth: .infinity)
            .cardBox(radius: 18)
            .clipShape(RoundedRectangle(cornerRadius: 18, style: .continuous))
    }

    /// A name and "Renamed"; being changed, the field takes the width.
    @ViewBuilder private func nameRow(_ id: String, _ label: String, _ note: String) -> some View {
        if renaming == id {
            row {
                TextField("", text: $name).modifier(ShortField()).onSubmit { saveName(id) }
                Button(L("apd3.save")) { saveName(id) }.buttonStyle(PillStyle(kind: .gray, height: 30, font: 13)).fixedSize()
            }
        } else {
            SetRow(title: label, note: note) {
                Button(L("apd3.rename")) { name = label; renaming = id }.buttonStyle(PillStyle(kind: .gray, height: 30, font: 13)).fixedSize()
            }
        }
    }

    private func saveName(_ id: String) {
        let n = name.trimmingCharacters(in: .whitespaces)
        if !n.isEmpty { store.act(["type": "renameDevice", "id": id, "label": n]) }
        renaming = nil
    }

    @ViewBuilder private func deviceDetail(_ d: Device) -> some View {
        PageBar(title: d.label) { open = nil }
        card {
            nameRow(d.id, d.label, L("dev.name"))
            line
            kv(L("dev.joined"), d.joined.map { Fmt.day($0) } ?? "—")
            line
            kv(L("dev.lastSeen"), PairText.lastSeen(d.lastSeen))
            if d.kind == "phone" {
                line
                kv(L("dev.platform"), PairText.platform(d.platform))
                line
                kv(L("dev.canUseThis"), PairText.access(d.access), red: d.access != "active")
            }
        }
        .padding(.top, 10)
        if d.kind == "phone" && d.access != "active" {
            Button(L("dev.allow")) { store.act(["type": "allowPhone", "phoneId": d.id]) }.buttonStyle(PillStyle(kind: .primary, height: 40, font: 14))
                .padding(.top, 12)
        }
        card {
            SetRow(title: d.kind == "phone" ? L("dev.removePhone") : L("dev.removePc"), note: d.kind == "phone" ? L("dev.removePhoneSmall") : L("dev.removePcSmall"), titleRed: true) {
                Button(L("dev.remove")) { confirm = "remove:" + d.id }.buttonStyle(PillStyle(kind: .danger, height: 30, font: 13)).fixedSize()
            }
        }
        .padding(.top, 12)
    }

    private func kv(_ k: String, _ v: String, red: Bool = false) -> some View {
        row { Text(k).font(.system(size: 14)); Spacer(); Text(v).font(.system(size: 13)).foregroundStyle(red ? Color.csRedText : Color.csSecondary) }
    }

    private func deviceRow(_ d: Device, sub: String, green: Bool) -> some View {
        Button { open = d.id } label: {
            row {
                VStack(alignment: .leading, spacing: 2) {
                    Text(d.label).font(.system(size: 15, weight: .semibold))
                    Text(sub).font(.system(size: 13))
                        .foregroundStyle(d.access == "denied" || d.access == "none" ? Color.csRedText : green ? Color.csOkFg : Color.csSecondary)
                }
                Spacer()
                RowChevron()
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }

    private var line: some View { Rectangle().fill(Color.csLine).frame(height: 1).padding(.leading, 18) }

    private func row<V: View>(@ViewBuilder _ v: () -> V) -> some View {
        HStack(spacing: 10) { v() }.padding(.horizontal, 18).padding(.vertical, 12).frame(minHeight: 48)
    }

    /// The confirm card (APDM3, APDM4, APDM5): danger in light red, keep in grey.
    private func confirmSheet(_ c: String) -> some View {
        let removing = c.hasPrefix("remove:")
        let id = String(c.dropFirst("remove:".count))
        let d = p.devices.first { $0.id == id }
        let title: String = removing ? L("dev.removeQ %@", d?.label ?? "") : c == "server" ? L("dev.serverQ") : L("dev.disconnectQ")
        let body: String = removing ? (d?.kind == "phone" ? L("dev.removePhoneBody") : L("dev.removePcBody"))
            : c == "server" ? L("dev.serverBody") : p.accountEmail.map { L("dev.disconnectBody %@", $0) } ?? L("dev.disconnectBodyNoEmail")
        return ZStack {
            Color.black.opacity(0.2).ignoresSafeArea().onTapGesture { confirm = nil }
            VStack(alignment: .leading, spacing: 12) {
                Text(title).font(.system(size: 16, weight: .bold))
                Text(body).font(.system(size: 13)).foregroundStyle(Color.csSecondary).fixedSize(horizontal: false, vertical: true)
                Button(removing ? L("dev.remove") : c == "server" ? L("dev.changeServer") : L("dev.disconnect")) {
                    if removing { store.act(["type": "removeDevice", "id": id]); open = nil } else { store.act(["type": "disconnect"]) }
                    confirm = nil
                }
                .buttonStyle(PillStyle(kind: .danger, height: 40, font: 14))
                // decisions B-37: "Keep", "Stay connected", "Keep this server".
                Button(removing ? L("dev.keep") : c == "server" ? L("dev.keepServer") : L("dev.keepConnected")) { confirm = nil }
                    .buttonStyle(PillStyle(kind: .gray, height: 40, font: 14))
            }
            .padding(24).frame(maxWidth: 400)
            .background(RoundedRectangle(cornerRadius: 22, style: .continuous).fill(Color.csCard).shadow(color: .black.opacity(0.2), radius: 24, y: 8))
            .padding(20)
        }
    }
}
