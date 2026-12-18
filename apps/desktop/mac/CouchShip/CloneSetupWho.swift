import SwiftUI

// The new “Who can talk with your clone?” in the waking, and the screen “Pick an address” when the server has the ID feature on,
// in its new look: pick the name on the computer, confirm with a tap on the phone (the phone checks it and claims it), and the computer notices it is claimed and goes on.

/// “Who can talk with your clone?”: two big cards, one tap; “Next” in the bar. Picked at once (`clone.setup.who`).
struct CloneWhoScreen: View {
    let s: CloneState
    let flow: CloneFlow
    @State private var at: Int?

    var body: some View {
        VStack(spacing: 0) {
            CloneWordsHead(title: L("clone.whoTitle"), sub: L("clone.whoSub"), s: s, flow: flow)
            VStack(spacing: 14) {
                card(0, L("clone.whoAsk"), L("clone.whoAskNote"), on: s.approval) { pick(true) }
                card(1, L("clone.whoOpen"), L("clone.whoOpenNote"), on: !s.approval) { pick(false) }
            }
            .frame(maxWidth: 560).padding(.top, 30)
            Text(L("clone.whoLater")).font(.system(size: 15)).foregroundStyle(Color.csFaint).padding(.top, 18)
            CloneProblem(text: flow.problem)
        }
        .fixedSize(horizontal: false, vertical: true)
        .cloneKeys(CloneKeys(here: s.here, at: $at, cards: 2, columns: 1, press: [{ pick(true) }, { pick(false) }], go: { flow.next(s.here) }, escape: flow.close))
        .accessibilityIdentifier("clone.who")
    }

    private func pick(_ ask: Bool) { flow.tell("clone.setup.who", ["approval": ask]) }

    private func card(_ i: Int, _ title: String, _ note: String, on: Bool, _ tap: @escaping () -> Void) -> some View {
        Button(action: tap) {
            HStack(alignment: .top, spacing: 14) {
                Image(systemName: on ? "largecircle.fill.circle" : "circle").font(.system(size: 20))
                    .foregroundStyle(on ? Color.csOrange : Color.csDotGray).padding(.top, 2)
                VStack(alignment: .leading, spacing: 6) {
                    Text(title).font(.system(size: 19, weight: .semibold)).foregroundStyle(Color.csText)
                    Text(note).font(.system(size: 15)).lineSpacing(3).foregroundStyle(Color.csSecondary).fixedSize(horizontal: false, vertical: true)
                }
                Spacer(minLength: 0)
            }
            .padding(.horizontal, 24).padding(.vertical, 20).contentShape(Rectangle())
            .background(RoundedRectangle(cornerRadius: 22, style: .continuous).fill(Color.cloneCard))
            .overlay(RoundedRectangle(cornerRadius: 22, style: .continuous).strokeBorder(on || at == i ? Color.csOrange : Color.csFaint.opacity(0.25), lineWidth: on ? 2 : 1))
        }
        .buttonStyle(.plain).accessibilityAddTraits(on ? .isSelected : [])
    }
}

/// “Pick an address” with the server giving IDs: named here, confirmed on the phone. Before “Use this one”: the name filled in, two
/// more to tap, a line that the next step is on the phone. After: “Pick up your phone and tap to confirm” with where to look, how it stands,
/// “Back” and “Send again”; taken on the phone (asked or by itself), the core goes on by itself within seconds.
struct CloneIdScreen: View {
    let s: CloneState
    let flow: CloneFlow
    @Bindable var id: CloneIdAsk
    @FocusState private var typing: Bool

    static let site = "openpeas.com/u/"

    var body: some View {
        Group {
            if id.waiting(s) { waiting } else { naming }
        }
        .onChange(of: s.ideas, initial: true) { _, i in if id.name.isEmpty, let f = i.first { id.type(f, flow) } }
        .onChange(of: s.idAsk?.answer) { _, a in id.answered(a, s) }
        .accessibilityIdentifier("clone.address.id")
    }

    private var naming: some View {
        VStack(spacing: 0) {
            CloneWordsHead(title: L("clone.address"), sub: L("clone.idSub"), s: s, flow: flow)
            if let bad = id.said { Text(bad).font(.system(size: 15)).foregroundStyle(Color.csRedText).padding(.top, 14) }
            field.padding(.top, 30)
            let others = Array(s.ideas.filter { $0 != id.name }.prefix(2))
            if !others.isEmpty {
                VStack(spacing: 10) {
                    Text(L("clone.idAlso")).font(.system(size: 15)).foregroundStyle(Color.csFaint)
                    CloneFlowRows(gap: 10) { ForEach(others, id: \.self) { n in ClonePill(text: n) { id.type(n, flow) } } }
                }
                .padding(.top, 18)
            }
            Text(L("clone.idRule")).font(.system(size: 15)).foregroundStyle(Color.csFaint).padding(.top, 18)
            Label(L("clone.idNextOnPhone"), systemImage: "iphone").font(.system(size: 15)).foregroundStyle(Color.csSecondary).padding(.top, 22)
            CloneProblem(text: flow.problem)
        }
        .fixedSize(horizontal: false, vertical: true)
        .task { if await CloneKeyboard.settled() { typing = true } }
    }

    private var field: some View {
        VStack(spacing: 10) {
            HStack(spacing: 0) {
                Text(verbatim: Self.site).foregroundStyle(Color.csFaint).fixedSize()
                TextField("", text: Binding(get: { id.name }, set: { id.type($0, flow) }))
                    .textFieldStyle(.plain).fontWeight(.semibold).focused($typing)
                    .onSubmit { id.ask(flow) }.onKeyPress(.escape) { flow.close(); return .handled }
                    .accessibilityLabel(L("clone.address") + ", " + Self.site)
                    .accessibilityIdentifier("clone.address.idName")
                switch id.check {
                case .free: mark(L("clone.addressFree"), .cloneOkDot, .cloneOk)
                case .looking: Spinner()
                default: EmptyView()
                }
            }
            .font(.system(size: 22))
            .padding(.horizontal, 26).frame(height: 64)
            .background(Capsule(style: .circular).fill(Color.cloneCard).shadow(color: Color.csOrange.opacity(0.10), radius: 15, y: 10))
            .overlay(Capsule(style: .circular).strokeBorder(Color.csOrange, lineWidth: 2).allowsHitTesting(false))
            if case .bad(let w) = id.check { mark(w, .csRed, .csRedText) }
        }
        .frame(maxWidth: 560)
    }

    private var waiting: some View {
        VStack(spacing: 0) {
            Text(L("clone.idPickUp")).font(.system(size: 30, weight: .bold)).padding(.top, 24)
            Text(L("clone.idWhere %@", id.name)).font(.system(size: 17)).lineSpacing(5).foregroundStyle(Color.csSecondary)
                .multilineTextAlignment(.center).fixedSize(horizontal: false, vertical: true).frame(maxWidth: 560).padding(.top, 12)
            Text(L("clone.idNoNotice")).font(.system(size: 14)).foregroundStyle(Color.csFaint).padding(.top, 10)
            HStack(spacing: 6) {
                if id.state(s) == .sent, !s.phonesAway { Spinner() }
                Text(id.line(s)).font(.system(size: 15)).foregroundStyle(id.state(s) == .failed ? Color.csRedText : Color.csSecondary)
            }
            .padding(.top, 22)
            .accessibilityIdentifier("clone.address.idState")
        }
        .fixedSize(horizontal: false, vertical: true)
    }

    private func mark(_ t: String, _ dot: Color, _ ink: Color) -> some View {
        HStack(spacing: 6) {
            Circle().fill(dot).frame(width: 8, height: 8)
            Text(t).font(.system(size: 15)).foregroundStyle(ink).fixedSize(horizontal: false, vertical: true)
        }
        .accessibilityElement(children: .combine)
    }
}

/// Where his face is while the phone is waited for: a big phone with a dot that comes and goes.
struct CloneIdPhoneMark: View {
    let size: CGFloat
    @State private var blink = false
    var body: some View {
        ZStack(alignment: .topTrailing) {
            Image(systemName: "iphone").font(.system(size: size * 0.62, weight: .light)).foregroundStyle(Color.csText)
            Circle().fill(Color.csOrange).frame(width: 14, height: 14).opacity(blink ? 1 : 0.25).offset(x: 8, y: -4)
        }
        .frame(width: size, height: size)
        .onAppear { if !Motion.reduce { withAnimation(.easeInOut(duration: 0.9).repeatForever()) { blink = true } } else { blink = true } }
        .accessibilityHidden(true)
    }
}

/// The name typed here and what came of asking the phone.
@MainActor @Observable final class CloneIdAsk {
    enum Check: Equatable { case none, looking, free, bad(String) }
    enum State { case sent, failed }
    var name = ""
    var check: Check = .none
    /// Why the last one did not go (the phone said no, the name was taken meanwhile).
    var said: String?
    /// “Back” tapped: back to naming, the request left as it is.
    var naming = false
    /// When “Send again” was last tapped.
    var again: Date?
    @ObservationIgnored private var looking: Task<Void, Never>?

    func waiting(_ s: CloneState) -> Bool {
        guard let a = s.idAsk, !naming, a.name == name || name.isEmpty else { return false }
        return !["no", "taken"].contains(a.answer ?? "")
    }

    func state(_ s: CloneState) -> State {
        ["phone", "busy", "net", "other"].contains(s.idAsk?.answer ?? "") ? .failed : .sent
    }

    func line(_ s: CloneState) -> String {
        switch s.idAsk?.answer {
        case "ok", "mine": L("clone.idConfirmed")
        case "phone": L("clone.idPhoneFailed")
        case "full": L("clone.idPhoneFull")
        case "busy", "net", "other": L("clone.idPhoneTrouble")
        default: s.phonesAway ? L("clone.idPhoneAway") : L("clone.idSent")
        }
    }

    func answered(_ a: String?, _ s: CloneState) {
        switch a {
        case "no": (said, naming) = (L("clone.idSaidNo"), true)
        case "taken": (said, naming, check) = (nil, true, .bad(L("clone.idTaken")))
        default: break
        }
    }

    /// Typed or picked: asked of the server whether it is free (`clone.setup.id.check`), the last one wins.
    func type(_ n: String, _ flow: CloneFlow) {
        name = n.trimmingCharacters(in: .whitespaces)
        said = nil
        looking?.cancel()
        guard !name.isEmpty else { check = .none; return }
        if name.count < 6 { check = .bad(L("clone.idShort")); return }
        if name.range(of: "^[A-Za-z0-9._-]+$", options: .regularExpression) == nil { check = .bad(L("clone.idLetters")); return }
        check = .looking
        let asked = name
        looking = Task {
            try? await Task.sleep(for: .milliseconds(300))
            guard !Task.isCancelled else { return }
            let r = await flow.send("clone.setup.id.check", ["name": asked])
            guard !Task.isCancelled, asked == name else { return }
            switch r.ok ? r.result : nil {
            case "available", "free": check = .free
            case "mine": check = .free
            case "taken": check = .bad(L("clone.idTaken"))
            case nil: check = .bad(L("clone.idNet"))
            default: check = .bad(L("clone.idNotAllowed"))
            }
        }
    }

    /// “Use this one” / “Send again”.
    func ask(_ flow: CloneFlow) {
        guard check == .free, !name.isEmpty else { return }
        if let a = again, Date().timeIntervalSince(a) < 30 { return }
        again = Date()
        naming = false
        said = nil
        flow.tell("clone.setup.id.ask", ["name": name])
    }

    var canAgain: Bool { again.map { Date().timeIntervalSince($0) >= 30 } ?? true }
}
