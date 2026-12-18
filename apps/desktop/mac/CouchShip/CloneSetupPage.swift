// “Wake up your clone”, in a window of its own (CloneWindow), one thing on a screen. Which screen it is comes from the core
// (`clone.setup.screen`); closing the page or the app and coming back goes on where it stopped. The picture stays
// where it is from screen to screen and only gets its colour back; everything else changes under it.

import PDFKit
import SwiftUI
import UniformTypeIdentifiers

struct CloneSetupPage: View {
    let store: StateStore
    let route: MainRoute
    @State private var flow: CloneFlow
    @State private var ans = CloneAnswer()
    /// The ID named here and asked of the phone.
    @State private var idAsk = CloneIdAsk()
    @State private var board = CloneKeyboard()
    /// What is asked twice over the page before it is done.
    @State private var sure: Sure?
    /// How short of room this question is, and which one that was found for.
    @State private var tight = 0
    @State private var tightFor = ""
    @State private var photo = ClonePhoto()

    enum Sure: Equatable { case pro, address(String) }

    init(store: StateStore, route: MainRoute) {
        self.store = store
        self.route = route
        let f = CloneFlow(store)
        f.close = { CloneDoor.close() }
        _flow = State(initialValue: f)
    }

    var body: some View {
        let s = CloneState(store)
        ZStack(alignment: .topLeading) {
            Color.clonePage.ignoresSafeArea()
            Group {
                switch s.screen {
                case "poster": ClonePosterScreen(s: s, flow: flow).transition(.opacity)
                default: column(s)
                }
            }
            .modifier(CloneKeysHere(board: board, here: s.here))
            .disabled(sure != nil).accessibilityHidden(sure != nil)
            if s.screen == nil, !s.awake { CloneIntro().transition(.opacity) }
            if let sure { confirm(sure, s).transition(.opacity) }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .modifier(ClonePhotoDrop(pick: photo))
        .foregroundStyle(Color.csText)
        .animation(CloneMotion.move, value: s.screen)
        .animation(CloneMotion.move, value: sure)
        .onAppear {
            CloneFace.shared.load(store)
            // Gone on with: the core looks again at what stopped it.
            if s.stage == "waking", s.screen != nil, !CloneStill.on, !CloneStill.posed { flow.start() }
            leaveIfDone(s)
        }
        .onChange(of: store.clone.profile) { _, _ in CloneFace.shared.load(store) }
        .onChange(of: s.here) { _, _ in flow.arrived() }
        .onChange(of: sure) { _, w in if w == nil { board.done() } }
        .onChange(of: s.thinking) { _, _ in flow.arrived() }
        .onChange(of: s.question, initial: true) { _, q in
            ans.take(q)
            pose(s)
        }
        .onChange(of: s.screen) { _, now in if now != "hello" { photo.drop() } }
        .onChange(of: s.screen) { was, now in if now == nil { leaveIfDone(s, poster: was == "poster") } }
    }

    /// Screenshots: what a tap would have opened.
    private func pose(_ s: CloneState) {
        if s.screen == "hello", let p = Arg.value("-CouchShipClone"), p.hasPrefix("photo") {
            photo.on = true
            if p == "photo-picked" { photo.pose() }
        }
        guard let p = Arg.value("-CouchShipClone"), s.question?.id != nil || s.screen == "address" else { return }
        switch p {
        case "picked": ans.picked = [1]
        case "own": ans.writing = true
        case "others": ans.others = true
        case "keys": ans.at = 1
        case "sure": sure = .pro
        case "address": sure = .address(s.ideas.first ?? "")
        case "moving": flow.pose()
        default:
            if p.hasPrefix("name:") { ans.type(String(p.dropFirst(5)), flow) }
            if p.hasPrefix("said:") { ans.name = s.ideas.first ?? ""; ans.check = .said(CloneAnswer.say(String(p.dropFirst(5)))) }
        }
    }

    /// “Skip sharing” tapped: it is there and nothing is open any more.
    /// Back from a try or a few more questions: to Settings, where they were asked for.
    private func leaveIfDone(_ s: CloneState, poster: Bool = false) {
        guard s.awake, s.screen == nil else { return }
        if poster { CloneDoor.done(route) } else { CloneDoor.close() }
    }

    // ------------------------------------------------------------------ one column under the picture

    /// How far down the picture is: in the middle with its words on the first two, else as drawn for each.
    private func top(_ s: CloneState, _ h: CGFloat) -> CGFloat {
        switch s.screen {
        case nil: max(40, (h - 400) / 2)
        case "hello": max(40, (h - 30 - 380) / 2)
        case "know": 120
        case "question":
            switch s.question?.kind {
            case "insight": 70
            case "tone", "tone_work", "does", "price": 40
            default: 56
            }
        default: 56
        }
    }
    private func size(_ s: CloneState) -> CGFloat {
        switch s.screen {
        case nil, "hello": 150
        case "know": 124
        default: 92
        }
    }

    /// Every choice, and “None of these, I’ll write my own” under them, are seen without scrolling, however many the model thought of.
    /// A question that is higher than the room: first the picture is smaller and all is closer together;
    /// still too high, what is under the cards goes into the bar, which is always there. Found out from how high it is, one step at a time.
    private static let small = (size: CGFloat(64), top: CGFloat(30))
    private func level(_ s: CloneState) -> Int { s.screen == "question" && tightFor == s.here ? tight : 0 }
    private func settle(_ s: CloneState, _ high: CGFloat, room: CGFloat) {
        guard s.screen == "question", s.question?.id != nil, !flow.moving else { return }
        let now = level(s), head = now > 0 ? Self.small.top + Self.small.size + 8 : top(s, 680) + size(s) + 12
        // Writing a long answer scrolls: only the first step is for that.
        guard head + high + (now > 0 ? 8 : 16) > room, now < (ans.writing ? 1 : 2) else { return }
        (tight, tightFor) = (now + 1, s.here)
    }

    private func column(_ s: CloneState) -> some View {
        GeometryReader { g in
            let bar = ["question", "address", "who"].contains(s.screen ?? "")
            VStack(spacing: 0) {
                ScrollViewReader { proxy in
                    ScrollView(.vertical) {
                        VStack(spacing: 0) {
                            Color.clear.frame(height: 0).id("top")
                            Group {
                                // Waiting for the phone: a phone in his place.
                                if s.screen == "address", s.idOnPhone, idAsk.waiting(s) {
                                    CloneIdPhoneMark(size: size(s))
                                } else {
                                    CloneAvatar(owner: s.owner, look: CloneLook(color: s.screen == "hello" ? 1 : s.color, asleep: s.screen == nil && !s.awake), size: level(s) > 0 ? Self.small.size : size(s))
                                        .overlay { if photo.over { Circle().strokeBorder(Color.csOrange, lineWidth: 3).padding(-8) } }
                                }
                            }
                                .padding(.top, level(s) > 0 ? Self.small.top : top(s, g.size.height))
                                // Asleep he is on the left, what he can do on the right; waking, he comes to the middle.
                                .offset(x: s.screen == nil && !s.awake ? CloneIntro.aside : 0)
                                .animation(Motion.reduce ? nil : .smooth(duration: 0.9), value: s.screen == nil)
                            under(s, width: g.size.width)
                                .padding(.horizontal, 24)
                                .environment(\.cloneTight, level(s))
                                .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { settle(s, $0, room: g.size.height - CloneBar.height) }
                            Color.clear.frame(height: level(s) > 0 ? 8 : 16).id("bottom")
                        }
                        .frame(maxWidth: .infinity)
                    }
                    .scrollBounceBehavior(.basedOnSize)
                    .onChange(of: s.here) { _, _ in proxy.scrollTo("top", anchor: .top) }
                    // The box just opened under the cards: in sight.
                    .onChange(of: ans.writing) { _, on in
                        if on { DispatchQueue.main.asyncAfter(deadline: .now() + 0.1) { withAnimation(CloneMotion.move) { proxy.scrollTo("bottom", anchor: .bottom) } } }
                    }
                }
                if bar {
                    CloneBar(s: s, flow: flow, ans: ans, id: idAsk, asking: sure != nil, full: level(s) > 1, sure: { sure = $0 })
                }
            }
        }
    }

    @ViewBuilder private func under(_ s: CloneState, width: CGFloat) -> some View {
        switch s.screen {
        case nil:
            CloneSleepScreen(flow: flow, later: { CloneDoor.close() })
        case "hello":
            if photo.on {
                ClonePhotoScreen(s: s, flow: flow, pick: photo).transition(.opacity)
            } else {
                CloneHelloScreen(s: s, flow: flow) {
                    // Who has one (from the phone) is not asked for it.
                    if CloneFace.shared.image != nil { flow.next(s.here) } else { withAnimation(CloneMotion.move) { photo.on = true } }
                }
                .task { await CloneFace.shared.look(store) }
            }
        case "know":
            CloneKnowScreen(s: s, flow: flow)
        case "page":
            CloneAboutScreen(s: s, flow: flow)
        case "who":
            CloneWhoScreen(s: s, flow: flow)
        case "address" where s.idOnPhone:
            CloneIdScreen(s: s, flow: flow, id: idAsk)
        case "address":
            CloneAddressScreen(s: s, flow: flow, ans: ans, use: { sure = .address($0) })
        default:
            CloneQuestionScreen(s: s, flow: flow, ans: ans, width: width, sure: { sure = $0 })
        }
    }

    @ViewBuilder private func confirm(_ what: Sure, _ s: CloneState) -> some View {
        switch what {
        case .pro:
            CloneConfirm(round: true, title: L("clone.proSure"), message: L("clone.proSureNote"), yes: L("clone.proOpen"), no: L("clone.thinkAgain"), go: {
                sure = nil
                if let q = ans.q { flow.answer(q, chose: [1]) }
            }, close: { sure = nil; ans.picked = [] })
        case .address(let name):
            CloneConfirm(round: true, title: L("clone.addressSure %@", name), message: L("clone.addressSureNote"), yes: L("clone.addressUse"), no: L("clone.thinkAgain"), go: {
                sure = nil
                ans.claim(name, flow)
            }, close: { sure = nil })
        }
    }
}

/// Asked once more before what can't be taken back. Return does it, Esc doesn't.
struct CloneConfirm: View {
    /// In the waking: its buttons. In Settings the app's own.
    var round = false
    let title: String
    let message: String
    let yes: String
    let no: String
    let go: () -> Void
    let close: () -> Void
    var body: some View {
        ZStack {
            Color.black.opacity(0.28).ignoresSafeArea().contentShape(Rectangle()).onTapGesture(perform: close)
            VStack(alignment: .leading, spacing: 0) {
                Text(title).font(.system(size: 22, weight: .semibold)).fixedSize(horizontal: false, vertical: true)
                Text(message).font(.system(size: 16)).lineSpacing(4).foregroundStyle(Color.csSecondary).fixedSize(horizontal: false, vertical: true).padding(.top, 10)
                Color.clear.frame(height: 24)
                if round {
                    HStack(spacing: 12) {
                        Spacer(minLength: 0)
                        Button(no, action: close).buttonStyle(CloneCapsule(kind: .gray)).keyboardShortcut(.cancelAction)
                        Button(yes, action: go).buttonStyle(CloneCapsule()).keyboardShortcut(.defaultAction)
                    }
                } else {
                    HStack(spacing: 12) {
                        Button(no, action: close).buttonStyle(PillStyle(kind: .gray, height: 48, font: 17)).keyboardShortcut(.cancelAction)
                        Button(yes, action: go).buttonStyle(PillStyle(kind: .primary, height: 48, font: 17)).keyboardShortcut(.defaultAction)
                    }
                }
            }
            .padding(28).frame(maxWidth: 440)
            .background(RoundedRectangle(cornerRadius: 24, style: .continuous).fill(Color.cloneCard).shadow(color: .black.opacity(0.2), radius: 24, y: 8))
            .padding(24)
            .accessibilityElement(children: .contain).accessibilityAddTraits(.isModal)
        }
    }
}

// ------------------------------------------------------------------ what is answered on this screen

/// What is picked and written on the question showing, until it is handed over.
@MainActor
@Observable
final class CloneAnswer {
    private(set) var q: CloneQuestion?
    var picked: [Int] = []
    var text = "" { didSet { if let id = q?.id, text != oldValue { CloneFlow.drafts[id] = text.isEmpty ? nil : text } } }
    /// The box for one's own words is open.
    var writing = false
    var keepQuiet = true
    /// What the keys are on.
    var at: Int?
    /// The price list as a file.
    var file: String?
    /// The sentence on the “How you come across to me” card, and whether other ways to say it are out.
    var insight = 0
    var others = false

    // The address.
    var name = ""
    var check: Check = .none
    @ObservationIgnored private var looking: Task<Void, Never>?
    @ObservationIgnored private var typed = false

    enum Check: Equatable { case none, looking, free, said(String) }

    func take(_ new: CloneQuestion?) {
        defer { q = new }
        guard let new, new.id != nil else { return }
        if new.id == q?.id {
            // Another set of ways to talk, the cards of my projects: nothing is picked among them yet.
            if new.options != q?.options { picked = []; at = nil }
            return
        }
        q = nil
        picked = new.chosen ?? new.picked
        text = new.id.flatMap { CloneFlow.drafts[$0] } ?? new.wrote
        writing = !text.isEmpty && new.canWrite && !["free", "free_work", "insight", "price"].contains(new.kind)
        keepQuiet = new.keepQuiet
        at = nil
        file = nil
        insight = 0
        others = false
    }

    func tick(_ i: Int) {
        if let at = picked.firstIndex(of: i) { picked.remove(at: at) } else { picked.append(i) }
    }

    var words: String { text.trimmingCharacters(in: .whitespacesAndNewlines) }
    /// Gone back to, and nothing on it changed.
    var same: Bool {
        guard let q, let chosen = q.chosen else { return false }
        return picked == chosen && words == q.wrote.trimmingCharacters(in: .whitespacesAndNewlines) && keepQuiet == q.keepQuiet && file == nil
    }

    // ---------------------------------------------------------------- the address

    /// The rules that need nobody: said while typing, without asking the server.
    nonisolated static func rule(_ name: String) -> String? {
        let n = name.lowercased()
        let edge = { (c: Character?) in c.map { $0.isASCII && ($0.isLetter || $0.isNumber) } ?? false }
        if !n.allSatisfy({ ($0.isASCII && ($0.isLetter || $0.isNumber)) || "._-".contains($0) }) { return "bad_chars" }
        if n.count > 30 { return "too_long" }
        if n.count < 6 { return "too_short" }
        return edge(n.first) && edge(n.last) ? nil : "bad_edge"
    }

    static func say(_ result: String) -> String {
        switch result {
        case "taken": L("clone.addressTaken")
        case "too_short": L("clone.addressShort")
        case "reserved": L("clone.addressReserved")
        case "too_long": L("clone.addressLong")
        case "bad_edge": L("clone.addressEdge")
        default: L("clone.addressChars")
        }
    }

    func fill(_ idea: String?, _ flow: CloneFlow) {
        guard !typed, name.isEmpty, let idea else { return }
        name = idea
        // It came from the server as free.
        check = .free
    }

    func type(_ n: String, _ flow: CloneFlow) {
        let small = n.lowercased()
        // The box also hands back what it was given when the cursor goes in.
        guard small != name || n != small else { return }
        typed = true
        if name != small { name = small }
        flow.problem = nil
        looking?.cancel()
        guard !small.isEmpty else { check = .none; return }
        if let r = Self.rule(small) { check = .said(Self.say(r)); return }
        check = .looking
        looking = Task {
            var wait = 500
            while !Task.isCancelled {
                try? await Task.sleep(for: .milliseconds(wait))
                guard !Task.isCancelled, name == small else { return }
                let r = await flow.send("clone.setup.address.check", ["name": small])
                guard !Task.isCancelled, name == small else { return }
                if r.error == "too_fast" { wait = 4000; continue }
                if r.ok { check = ["available", "yours"].contains(r.result ?? "") ? .free : .said(Self.say(r.result ?? "")) }
                else {
                    // Not reached: said, and asked again by itself until it is.
                    check = .said(r.error == "offline" || r.error == "unreachable" ? L("clone.addressOffline") : r.text ?? L("clone.err.failed"))
                    wait = 4000
                    continue
                }
                return
            }
        }
    }

    func claim(_ name: String, _ flow: CloneFlow) {
        check = .looking
        flow.problem = nil
        Task {
            let r = await flow.send("clone.setup.address.claim", ["from": "address", "name": name])
            if r.ok, r.result != "yours", let w = r.result { withAnimation(CloneMotion.move) { check = .said(Self.say(w)) } }
            else if !r.ok {
                withAnimation(CloneMotion.move) {
                    check = .free
                    flow.problem = r.text
                }
            }
        }
    }
}

// ------------------------------------------------------------------ shared lines

/// A screen's words: what it says to the answer before, the question, what picking does; then, when it has to
/// say so, what it did not keep and why it can't think now.
struct CloneWordsHead: View {
    var above: String? = nil
    let title: String
    var sub: String = ""
    var big = false
    /// From the picture to the title, and from the title to what is under it.
    var gap: CGFloat = 26
    var subGap: CGFloat = 10
    var s: CloneState
    var flow: CloneFlow
    @Environment(\.cloneTight) private var tight

    var body: some View {
        VStack(spacing: 0) {
            if !s.leftOut.isEmpty { Text(CloneReply.leftOut(s.leftOut)).wake(16, 24).foregroundStyle(Color.csRedText).padding(.top, 22) }
            if let above { Text(above).wake(16, 24).foregroundStyle(Color.csFaint).padding(.top, tight > 0 ? 12 : 22) }
            Text(CloneWords.balanced(title, line: 24)).wake(big ? 38 : 32, big ? 46 : 40, .semibold, track: -0.6)
                .padding(.top, big ? gap : tight > 0 ? (above == nil ? 18 : 4) : above == nil ? 34 : 10)
                .accessibilityAddTraits(.isHeader)
            if !sub.isEmpty {
                Text(Fmt.noOrphan(sub)).wake(big ? 18 : 17, big ? 28 : 26).foregroundStyle(Color.csSecondary).padding(.top, tight > 0 ? 4 : subGap)
                    .frame(maxWidth: big ? 560 : 760)
            }
            if let trouble = s.trouble {
                VStack(spacing: 10) {
                    Text(trouble).wake(16, 24).foregroundStyle(Color.csSecondary)
                    CloneRetry(flow: flow, still: s.trouble != nil, height: 36, font: 14)
                }
                .padding(.top, 16)
            }
        }
        .multilineTextAlignment(.center)
        .fixedSize(horizontal: false, vertical: true)
        .frame(maxWidth: 860)
    }
}

/// What went wrong with what was just tapped, red, where it was tapped.
struct CloneProblem: View {
    let text: String?
    var body: some View {
        if let text {
            Text(text).font(.system(size: 15, weight: .semibold)).foregroundStyle(Color.csRedText)
                .multilineTextAlignment(.center).fixedSize(horizontal: false, vertical: true)
                .padding(.top, 16).transition(.opacity)
        }
    }
}

/// “Try again”: trying shows at once; no better after a moment, it says so (a limit not back yet is not tried for nothing).
struct CloneRetry: View {
    let flow: CloneFlow
    /// What was wrong is still wrong.
    let still: Bool
    var height: CGFloat = 36
    var font: CGFloat = 14
    @State private var trying = false
    @State private var tried = false
    var body: some View {
        Button(L(trying ? "clone.retrying" : tried && still ? "clone.retryStill" : "clone.retry")) {
            trying = true
            flow.tell("clone.setup.retry")
            Task {
                try? await Task.sleep(for: .seconds(1.5))
                withAnimation(CloneMotion.move) { trying = false; tried = true }
            }
        }
        .buttonStyle(CloneCapsule(kind: .gray, height: height, font: font, pad: 18)).disabled(trying)
    }
}

/// It is thinking: nothing at first, after a few seconds it says so.
struct CloneThinking: View {
    @State private var late = CloneStill.on
    var body: some View {
        Text(L("clone.thinking")).font(.system(size: 16)).foregroundStyle(Color.csFaint).opacity(late ? 1 : 0)
            .frame(maxWidth: .infinity, minHeight: 120)
            .accessibilityHidden(!late)
            .task {
                try? await Task.sleep(for: .seconds(2.5))
                withAnimation(CloneMotion.move) { late = true }
            }
    }
}

// ------------------------------------------------------------------ asleep, awake, nearly knows me

private struct CloneSleepScreen: View {
    let flow: CloneFlow
    let later: () -> Void
    @State private var at: Int?
    var body: some View {
        VStack(spacing: 0) {
            Text(L("clone.wakeTitle")).wake(38, 46, .semibold, track: -0.6).padding(.top, 44).accessibilityAddTraits(.isHeader)
            Text(L("clone.wakeSub")).wake(18, 28).foregroundStyle(Color.csSecondary).padding(.top, 10)
            CloneButton(title: L("clone.wake"), off: flow.sentFrom != nil, wide: true, tap: wake).padding(.top, 34)
            CloneLink(title: L("clone.later"), keyed: at == 0, tap: later).padding(.top, 10)
            CloneProblem(text: flow.problem)
        }
        .multilineTextAlignment(.center).frame(maxWidth: 400).fixedSize(horizontal: false, vertical: true)
        .offset(x: CloneIntro.aside)
        .cloneKeys(CloneKeys(here: "", at: $at, cards: 0, columns: 1, press: [later], go: wake, escape: later))
    }
    private func wake() { flow.leave("clone.setup.start", ["lang": flow.lang], from: "asleep") }
}

/// What it can do, said one sentence after the other: pale first, each lit in turn, as if told; nothing to click.
struct SaidInTurn: View {
    /// Their names in the strings (`clone.can.…`, and `…Sub` for the line under it).
    let what: [String]
    @State private var lit = CloneStill.on || Motion.reduce
    var body: some View {
        VStack(alignment: .leading, spacing: 26) {
            ForEach(Array(what.enumerated()), id: \.offset) { i, what in
                let after = 0.4 + Double(i) * 1.1
                VStack(alignment: .leading, spacing: 5) {
                    Text(L("clone.can." + what)).wake(27, 36, .semibold, track: -0.3)
                        .opacity(lit ? 1 : 0.22)
                        .animation(.easeOut(duration: 0.7).delay(after), value: lit)
                    Text(Fmt.noOrphan(L("clone.can." + what + "Sub"))).wake(16, 24).foregroundStyle(Color.csFaint)
                        .opacity(lit ? 1 : 0).offset(y: lit ? 0 : 5)
                        .animation(.easeOut(duration: 0.6).delay(after + 0.35), value: lit)
                }
                .accessibilityElement(children: .combine)
            }
        }
        .fixedSize(horizontal: false, vertical: true)
        .frame(width: 420, alignment: .leading)
        .allowsHitTesting(false)
        .onAppear { lit = true }
    }
}

/// Beside him asleep: what waking him adds. What works without him is said on the welcome page (WelcomePage).
struct CloneIntro: View {
    /// How far from the middle he and the button are while this is beside him.
    static let aside: CGFloat = -248
    var body: some View {
        SaidInTurn(what: ["people", "asks"])
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
            .padding(.leading, 512)
            .allowsHitTesting(false)
    }
}

/// The words come up one after the other, once his colour is back.
private struct CloneHelloScreen: View {
    let s: CloneState
    let flow: CloneFlow
    let go: () -> Void
    @State private var up = CloneStill.on || Motion.reduce
    @State private var at: Int?
    var body: some View {
        VStack(spacing: 0) {
            rise(Text(L("clone.hello")).wake(38, 46, .semibold, track: -0.6).accessibilityAddTraits(.isHeader), 1.6).padding(.top, 56)
            rise(Text(Fmt.noOrphan(L("clone.helloSub"))).wake(18, 28).foregroundStyle(Color.csSecondary), 2.0).padding(.top, 12).frame(maxWidth: 560)
            rise(CloneButton(title: L("clone.helloGo"), off: flow.sentFrom != nil, wide: true, tap: go), 2.4).padding(.top, 40)
            CloneProblem(text: flow.problem)
        }
        .multilineTextAlignment(.center).fixedSize(horizontal: false, vertical: true)
        .cloneKeys(CloneKeys(here: s.here, at: $at, cards: 0, columns: 1, press: [], go: go, escape: flow.close))
        .onAppear { up = true }
    }
    private func rise(_ v: some View, _ after: Double) -> some View {
        v.opacity(up ? 1 : 0).offset(y: up ? 0 : 8).animation(.easeOut(duration: 0.9).delay(after), value: up)
    }
}

/// “I think I know you now”: it says so itself once it has enough.
private struct CloneKnowScreen: View {
    let s: CloneState
    let flow: CloneFlow
    @State private var at: Int?
    var body: some View {
        if s.moreDone { more } else { know }
    }

    /// “Make it more like you” ended a few: “A few more” or “That’s enough for now”.
    private var more: some View {
        VStack(spacing: 0) {
            CloneWordsHead(title: L("clone.moreDone"), sub: L("clone.moreDoneSub"), big: true, gap: 38, subGap: 14, s: s, flow: flow)
            CloneButton(title: L("clone.moreAgain"), off: flow.sentFrom != nil) { flow.more(s.here) }.padding(.top, 40)
            CloneLink(title: L("clone.moreEnough"), keyed: at == 0) { flow.next(s.here) }.padding(.top, 10)
            CloneProblem(text: flow.problem)
        }
        .fixedSize(horizontal: false, vertical: true)
        .cloneKeys(CloneKeys(here: s.here, at: $at, cards: 0, columns: 1, press: [{ flow.next(s.here) }], go: { flow.more(s.here) }, escape: flow.close))
    }

    private var know: some View {
        VStack(spacing: 0) {
            CloneWordsHead(title: L("clone.know"), sub: L("clone.knowSub"), big: true, gap: 38, subGap: 14, s: s, flow: flow)
            if let w = s.withoutText { Text(w).font(.system(size: 15)).lineSpacing(4).foregroundStyle(Color.csFaint).multilineTextAlignment(.center).padding(.top, 14).frame(maxWidth: 560) }
            CloneButton(title: L("clone.look"), off: flow.sentFrom != nil) { flow.next(s.here) }.padding(.top, 40)
            CloneLink(title: L("clone.askMore"), keyed: at == 0) { flow.more(s.here) }.padding(.top, 10)
            CloneProblem(text: flow.problem)
        }
        .fixedSize(horizontal: false, vertical: true)
        .cloneKeys(CloneKeys(here: s.here, at: $at, cards: 0, columns: 1, press: [{ flow.more(s.here) }], go: { flow.next(s.here) }, escape: flow.close))
    }
}

// ------------------------------------------------------------------ the bar

/// The buttons stay where they are: back on the left, on the right what goes on from here.
struct CloneBar: View {
    let s: CloneState
    let flow: CloneFlow
    let ans: CloneAnswer
    var id = CloneIdAsk()
    /// Asked once more over the page: the solid orange is there, not here too.
    let asking: Bool
    /// No room under the cards: “Show me others” and “None of these, I’ll write my own” are here, in the middle.
    var full = false
    let sure: (CloneSetupPage.Sure) -> Void
    static let height: CGFloat = 88

    var body: some View {
        HStack(spacing: 16) {
            if s.screen == "address", s.idOnPhone, id.waiting(s) {
                // Waiting for the phone: “Back” is back to naming it, the request left as it is.
                CloneLink(title: L("clone.back")) { withAnimation(CloneMotion.move) { id.naming = true } }.keyboardShortcut("[", modifiers: .command)
            } else if s.canBack { CloneLink(title: L("clone.back")) { flow.back(s.here) }.keyboardShortcut("[", modifiers: .command) }
            Spacer(minLength: 8)
            if s.screen == "who" {
                CloneButton(title: L("clone.next")) { flow.next(s.here) }.padding(.trailing, 10)
                    .accessibilityIdentifier("clone.who.next")
            } else if s.screen == "address", s.idOnPhone {
                // Named here, confirmed on the phone; no “I have one now”: the core finds it by itself.
                if id.waiting(s) {
                    CloneLink(title: L("clone.idAgain")) { id.ask(flow) }.disabled(!id.canAgain)
                        .accessibilityIdentifier("clone.address.idAgain")
                } else {
                    CloneButton(title: L("clone.idUse"), off: id.check != .free || asking) { id.ask(flow) }.padding(.trailing, 10)
                        .accessibilityIdentifier("clone.address.idUse")
                }
            } else if s.screen == "address" {
                CloneButton(title: L("clone.addressUse"), off: ans.check != .free || ans.name.isEmpty || asking) { sure(.address(ans.name)) }.padding(.trailing, 10)
            } else if let q = s.question, q.id != nil, !flow.moving {
                right(q)
            }
        }
        .padding(.horizontal, 26).frame(height: Self.height)
        .overlay { if full, let q = s.question, q.id != nil, !flow.moving, !ans.writing { middle(q) } }
        .background(Color.clonePage)
        .animation(CloneMotion.move, value: ans.writing)
    }

    private func middle(_ q: CloneQuestion) -> some View {
        HStack(spacing: 8) {
            if q.canReroll { CloneLink(title: L(s.thinking ? "clone.rerolling" : "clone.reroll")) { flow.tell("clone.setup.reroll") }.disabled(s.thinking) }
            if CloneQuestionScreen.offersOwn(q) { CloneLink(title: L(CloneQuestionScreen.ownWords(q))) { withAnimation(CloneMotion.move) { ans.writing = true } } }
        }
        .fixedSize()
    }

    @ViewBuilder private func right(_ q: CloneQuestion) -> some View {
        let go = CloneGo(s: s, q: q, ans: ans, flow: flow)
        switch q.kind {
        case "insight", "work_fork", "pro":
            if s.canNext { CloneLink(title: L("clone.continue")) { flow.next(s.here) } }
        case "materials":
            if s.files.isEmpty { CloneLink(title: L("clone.filesLater")) { flow.answer(q) } } else { CloneButton(title: L("clone.continue")) { flow.answer(q) }.padding(.trailing, 10) }
        default:
            // As drawn, one thing to go on with: “Skip this one” until something is picked or written, then “Continue” in its place. Only where he
            // writes a few words are both there, and “Done” with nothing written skips too.
            let free = ["free", "free_work"].contains(q.kind)
            let skips = q.canSkip && !["gender", "age"].contains(q.kind) && !s.canNext
            if skips, free || !go.shows || !go.ready {
                CloneLink(title: L(free ? "clone.skip" : "clone.skipThis")) { flow.answer(q) }
            }
            if go.shows, go.ready || free || !skips {
                CloneButton(title: L(q.many || ["gender", "age", "price"].contains(q.kind) ? "clone.continue" : "clone.ok"), off: !go.ready && !(free && skips)) {
                    if go.ready { go.run() } else { flow.answer(q) }
                }
                .padding(.trailing, 10)
            } else if s.canNext {
                CloneLink(title: L("clone.continue")) { flow.next(s.here) }
            }
        }
    }
}

/// The button that goes on: on which questions there is one, when it can be pressed, what it hands over.
@MainActor
struct CloneGo {
    let s: CloneState
    let q: CloneQuestion
    let ans: CloneAnswer
    let flow: CloneFlow

    private var asked: Bool { ["gender", "age"].contains(q.kind) }
    var shows: Bool { q.many || asked || ["price", "free", "free_work"].contains(q.kind) || ans.writing }
    var ready: Bool {
        if s.canNext, ans.same { return true }
        switch q.kind {
        case "gender", "age": return !ans.picked.isEmpty
        case "price": return ans.picked.first == 1 ? !ans.words.isEmpty || ans.file != nil : !ans.picked.isEmpty
        default: return q.many ? !ans.picked.isEmpty || !ans.words.isEmpty : !ans.words.isEmpty
        }
    }

    func run() {
        guard shows, ready else { return }
        if s.canNext, ans.same { return flow.next(s.here) }
        switch q.kind {
        case "gender", "age": flow.answer(q, chose: ans.picked, keepQuiet: ans.keepQuiet)
        case "price":
            let list = ans.picked.first == 1
            flow.answer(q, chose: ans.picked, text: list && ans.file == nil ? ans.text : "", file: list ? ans.file : nil)
        default: flow.answer(q, chose: q.many ? ans.picked : [], text: ans.text)
        }
    }
}
