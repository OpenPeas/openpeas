// The two ways into waking the clone: a card on top of Home while it sleeps, and the “Your clone” row in Settings.

import SwiftUI

/// On top of Home until it is awake; the × puts it away (the row in Settings stays).
struct CloneHomeCard: View {
    let store: StateStore
    let route: MainRoute
    /// Put away while it slept, or halfway through: each on its own, so that stopping halfway is said once more.
    static let key = "couchship.clone.card.hidden"
    @AppStorage(Self.key) private var hidden = ""

    static func shows(_ store: StateStore, hidden: String) -> Bool {
        let s = CloneState(store)
        return (s.there ? !s.elsewhere && !s.awake : noPhone(store)) && !hidden.split(separator: ",").contains(Substring(mark(s)))
    }
    /// No phone, no account, so no clone yet: the card says what comes first, else nobody here would know of it.
    static func noPhone(_ store: StateStore) -> Bool {
        guard case .up = store.link else { return false }
        return PairingState(store.ui.setup).noPhone
    }
    private static func mark(_ s: CloneState) -> String { s.there ? s.stage : "phone" }

    var body: some View {
        let s = CloneState(store), half = s.stage == "waking"
        HStack(spacing: 14) {
            CloneFaceView(owner: s.owner.isEmpty ? NSFullUserName() : s.owner, look: CloneLook(color: s.color, asleep: !half), shadow: false).frame(width: 48, height: 48)
            VStack(alignment: .leading, spacing: 3) {
                Text(Fmt.noOrphan(L(!s.there ? "clone.cardPhone" : half ? "clone.cardHalf" : "clone.cardTitle"))).font(.system(size: 17, weight: .semibold))
                Text(L("clone.cardSub")).font(.system(size: 13)).lineSpacing(2).foregroundStyle(Color.csSecondary)
            }
            .fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 4)
            Button(L(!s.there ? "clone.cardConnect" : half ? "clone.cardGo" : "clone.wake")) {
                guard !s.there else { return CloneDoor.open(store, route) }
                route.go("phone")
                route.wakeNext = true
            }
                .buttonStyle(PillStyle(kind: .soft, height: 36, font: 14)).fixedSize()
                .padding(.trailing, 22)
        }
        .padding(.leading, 16).padding(.trailing, 10).padding(.vertical, 14)
        .frame(maxWidth: .infinity)
        .cardBox()
        .overlay(alignment: .topTrailing) {
            Button { withAnimation(Motion.removal) { hidden = (hidden.split(separator: ",").map(String.init) + [Self.mark(s)]).joined(separator: ",") } } label: {
                Image(systemName: "xmark").font(.system(size: 10, weight: .bold)).foregroundStyle(Color.csFaint).frame(width: 26, height: 26).contentShape(Rectangle())
            }
            .buttonStyle(.plain).padding(4)
            .help(L("clone.cardClose")).accessibilityLabel(L("clone.cardClose"))
        }
        .accessibilityElement(children: .contain)
        .onAppear { CloneFace.shared.load(store) }
    }
}

/// “Your clone” in Settings, and how it is now at the right. Awake it opens its settings, else the waking.
struct CloneSettingsRow: View {
    let store: StateStore
    let route: MainRoute

    private func now(_ s: CloneState) -> String {
        if !s.there { return "" }
        if s.elsewhere { return L(s.online ? "clone.online" : "clone.offline") }
        switch s.stage {
        case "asleep": return L("clone.rowAsleep")
        case "waking": return L("clone.rowHalf")
        default: return L(s.online ? "clone.online" : "clone.offline")
        }
    }

    var body: some View {
        let s = CloneState(store)
        Button { if s.awake || s.elsewhere { CloneSettingsPage.go(route) } else { CloneDoor.open(store, route) } } label: {
            HStack(spacing: 12) {
                VStack(alignment: .leading, spacing: 1) {
                    Text(L("clone.yours")).font(.system(size: 14, weight: .semibold))
                    if !s.there { Text(L("clone.rowNoPhone")).font(.system(size: 12)).foregroundStyle(Color.csSecondary).fixedSize(horizontal: false, vertical: true) }
                }
                Spacer(minLength: 4)
                Text(now(s)).font(.system(size: 13)).foregroundStyle(Color.csSecondary)
                if s.there { RowChevron() }
            }
            .foregroundStyle(Color.csText)
            .padding(.horizontal, 16).padding(.vertical, 10).frame(minHeight: 52)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(!s.there)
        .opacity(s.there ? 1 : 0.55)
        .cardBox()
        .accessibilityLabel(L("clone.yours")).accessibilityValue(now(s))
    }
}

/// Waking it all over again (from Settings): what goes and what stays is said first, only then is it done.
struct CloneAgainConfirm: View {
    let store: StateStore
    let route: MainRoute
    let close: () -> Void
    @State private var problem: String?

    var body: some View {
        CloneConfirm(title: L("clone.again"), message: [L("clone.againNote"), problem].compactMap { $0 }.joined(separator: "\n"),
                     yes: L("clone.againDo"), no: L("clone.thinkAgain"), go: {
            let f = CloneFlow(store)
            Task {
                let r = await f.send("clone.setup.start", ["again": true, "confirm": true, "lang": f.lang])
                guard r.ok else { problem = r.text; return }
                // Opened before the state has it asleep, the page takes it for done and closes again.
                for _ in 0..<40 where CloneState(store).screen == nil { try? await Task.sleep(for: .milliseconds(100)) }
                close()
                CloneDoor.open(store, route)
            }
        }, close: close)
    }
}
