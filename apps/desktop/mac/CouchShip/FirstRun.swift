// The first run, from “Welcome” to the home page, and the two screens that take its place later: no Claude Code, this computer was
// removed. All in the look of waking the clone: the window
// is plain white; on the left, always in the same place, the icon, one title, one orange button; on the right what this step is about.

import SwiftUI
import UserNotifications

/// The left side, the same on every screen: only its words change, nothing of it moves. In a narrow window (the main window in use is 540
/// wide, and “This computer was disconnected” comes up in it) the same one above the other.
struct FirstFrame<Right: View>: View {
    /// Which screen it is: another one comes in on the right.
    let of: String
    /// “Step 1 of 3”, small over the title; none on the welcome and the two that come later.
    var step: Int? = nil
    let title: String
    var sub: String? = nil
    var go: (title: String, off: Bool, tap: () -> Void)? = nil
    var other: (title: String, tap: () -> Void)? = nil
    /// Under the button, small and red: “Not yours? Disconnect”.
    var undo: (title: String, tap: () -> Void)? = nil
    /// The icon is there already.
    var still = false
    @ViewBuilder let right: () -> Right
    @State private var up = CloneStill.on || Motion.reduce

    var body: some View {
        ZStack {
            Color.clonePage.ignoresSafeArea()
            GeometryReader { g in
                if g.size.width >= 900 {
                    HStack(spacing: 80) {
                        left.frame(width: 360, height: 368, alignment: .top)
                        // As tall as it needs; where it is taller than the window it scrolls, the left side stays.
                        ViewThatFits(in: .vertical) {
                            right()
                            ScrollView { right().padding(.vertical, 40) }.scrollBounceBehavior(.basedOnSize)
                        }
                        .frame(width: 420, alignment: .leading)
                        .modifier(ComesIn(of: of))
                    }
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                } else {
                    ScrollView {
                        VStack(spacing: 44) {
                            left.frame(maxWidth: 420)
                            right().modifier(ComesIn(of: of))
                        }
                        .padding(.vertical, 48).frame(maxWidth: .infinity, minHeight: g.size.height)
                    }
                    .scrollBounceBehavior(.basedOnSize)
                }
            }
        }
        .animation(CloneMotion.move, value: of)
        .onAppear { up = true }
    }

    private var left: some View {
        VStack(spacing: 0) {
            Image(nsImage: NSApp.applicationIconImage).resizable().interpolation(.high).frame(width: 168, height: 168)
                .opacity(up || still ? 1 : 0).scaleEffect(up || still ? 1 : 0.94)
                .animation(.timingCurve(0.2, 0.8, 0.2, 1, duration: 0.7), value: up)
                .accessibilityHidden(true)
            // In the room there is between the icon and the title: the title stands where it stands without it.
            Text(step.map { L("setup2.step %lld", $0) } ?? " ").font(.system(size: 14)).foregroundStyle(Color.csFaint).frame(height: 34, alignment: .center).accessibilityHidden(step == nil)
            Text(title).wake(38, 46, .semibold, track: -0.6).accessibilityAddTraits(.isHeader)
            if let sub { Text(Fmt.noOrphan(sub)).wake(18, 28).foregroundStyle(Color.csSecondary).padding(.top, 10) }
            if let go {
                CloneButton(title: go.title, off: go.off, wide: true, tap: go.tap).keyboardShortcut(.defaultAction).padding(.top, 34)
            }
            if let other { CloneLink(title: other.title, tap: other.tap).padding(.top, go == nil ? 26 : 10) }
            if let undo {
                Button(action: undo.tap) { Text(undo.title).font(.system(size: 14)).foregroundStyle(Color.csDangerText).padding(6).contentShape(Rectangle()) }
                    .buttonStyle(.plain).help(L("apd4.notMeBody")).padding(.top, 2)
            }
        }
        .multilineTextAlignment(.center).fixedSize(horizontal: false, vertical: true)
        .contentTransition(.opacity)
    }
}

/// Another screen's right side: fading in from a little below, the one before only fading.
private struct ComesIn: ViewModifier {
    let of: String
    func body(content: Content) -> some View {
        content.id(of).transition(.asymmetric(insertion: .opacity.combined(with: .offset(y: Motion.reduce ? 0 : 10)), removal: .opacity))
    }
}

/// Sentences on the right that stand there, as those said in turn do (SaidInTurn) but all at once.
struct FirstLines: View {
    let lines: [(title: String, sub: String)]
    var body: some View {
        VStack(alignment: .leading, spacing: 26) {
            ForEach(Array(lines.enumerated()), id: \.offset) { _, l in
                VStack(alignment: .leading, spacing: 5) {
                    Text(l.title).wake(27, 36, .semibold, track: -0.3)
                    Text(Fmt.noOrphan(l.sub)).wake(16, 24).foregroundStyle(Color.csFaint)
                }
                .accessibilityElement(children: .combine)
            }
        }
        .fixedSize(horizontal: false, vertical: true).frame(width: 420, alignment: .leading)
    }
}

/// The first window there is (assets/mockups/mac-v1/welcome.html): what it is and what it does, the four things said one after the
/// other. “Start” waits until Claude Code was looked for.
struct WelcomePage: View {
    let ready: Bool
    let go: () -> Void
    var body: some View {
        FirstFrame(of: "welcome", title: L("setup2.welcomeTitle"), sub: L("app.slogan"), go: (L(ready ? "setup2.start" : "setup2.looking"), !ready, go)) {
            SaidInTurn(what: ["phone", "daily", "yourClone", "asks"])
        }
    }
}

/// Between “Next” and waking the clone: the core starts over for the account, a few seconds; the left side stays as it was.
struct FirstWaiting: View {
    var body: some View {
        FirstFrame(of: "waiting", step: 3, title: L("setup2.doneTitle"), sub: L("first.waiting"), go: (L("first.next"), true, {}), still: true) { Color.clear.frame(height: 1) }
            .foregroundStyle(Color.csText)
    }
}

/// The first-run screens: Welcome → Install into Claude Code → Connect phone → Done → Wake the clone (a window of its own).
struct SetupView: View {
    let store: StateStore
    let route: MainRoute
    @State private var showChanges = false
    @State private var plan: JSON = .null
    @State private var installError: String?
    /// Which of the three install steps failed: the ones before it ticked, it crossed, said in plain words.
    @State private var failedStep: String?
    /// How many of the three are through; the page stays until they were seen, though the core is at the next step already.
    @State private var through = 0
    @State private var installing = false
    @State private var busy = false
    /// The welcome screen was passed (a window at once, no system dialog first).
    @AppStorage("couchship.setup.welcomed") private var welcomed = false
    /// “Skip the phone for now”: “Done” without the phone part, then on to this Mac.
    @State private var localDone = false
    // “Done”'s switches, all four on (daily suggestions too).
    @State private var wantLogin = true
    @State private var wantUpdates = true
    @State private var wantNotes = true
    @State private var wantDaily = true

    var body: some View {
        let s = store.ui
        content(s.screen, PairingState(s.setup))
            .foregroundStyle(Color.csText)
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .onAppear(perform: pose)
    }

    /// Screenshots: halfway through, gone wrong, what changes unfolded, no phone.
    private func pose() {
        switch Arg.value("-CouchShipSetup") {
        case "running": (installing, through) = (true, 1)
        case "failed": (through, failedStep, installError) = (1, "plugin", L("setup2.failed_plugin"))
        case "details": showChanges = true
        case "local": localDone = true
        default: break
        }
    }

    @ViewBuilder private func content(_ screen: String, _ p: PairingState) -> some View {
        if localDone {
            done(p, phone: false)
        } else if installing {
            install(p)
        } else if !welcomed && (screen == "checking" || screen == "APD0" || screen == "APD1" || screen.isEmpty) {
            WelcomePage(ready: screen == "APD0" || screen == "APD1") { withAnimation(CloneMotion.move) { welcomed = true } }
        } else {
            switch screen {
            case "APD0": noClaude(p)
            case "APD1": install(p)
            case "APDA", "APD2":
                // Straight on to the phone (one code installs the app and connects).
                phone(p, screen).onAppear { act(store, ["type": "goStep", "step": 3]) }
            case "APD3": phone(p, screen)
            case "APD4": done(p, phone: true)
            case "APDM6": removed
            default:
                ZStack {
                    Color.clonePage.ignoresSafeArea()
                    VStack(spacing: 12) { ProgressView(); Text(L("shell.connecting")).wake(16, 24).foregroundStyle(Color.csSecondary) }
                }
            }
        }
    }

    // ------------------------------------------------------------------ no Claude Code, or too old (lowest 2.1.317)

    private func noClaude(_ p: PairingState) -> some View {
        FirstFrame(of: "noClaude", title: L("apd0.title"), sub: p.claudeFound ? L("apd0.old %@", p.claudeVersion ?? "") : L("apd0.none"),
                   go: (L("apd0.howto"), false, { NSWorkspace.shared.open(URL(string: "https://docs.anthropic.com/en/docs/claude-code/setup")!) }),
                   other: (L("apd0.recheck"), { act(store, ["type": "recheckClaude"]) })) {
            FirstLines(lines: [(L("first.why"), L("first.whySub")), (L("first.guide"), p.claudeFound ? L("apd0.min") : L("first.guideSub")), (L("first.back"), L("first.backSub"))])
        }
    }

    // ------------------------------------------------------------------ 1. into Claude Code

    private func install(_ p: PairingState) -> some View {
        FirstFrame(of: showChanges ? "details" : "install", step: 1, title: L("apd1.title"), sub: L("first.found %@", p.claudeVersion ?? "—"),
                   go: (L(installing ? "apd1.installing" : installError == nil ? "apd1.install" : "setup2.tryAgain"), installing, { install() }),
                   other: installing ? nil : (L(showChanges ? "setup2.hideDetails" : "setup2.details"), {
                       withAnimation(CloneMotion.move) { showChanges.toggle() }
                       if showChanges { Task { plan = await fetchPlan() } }
                   })) {
            if showChanges { changes } else {
                VStack(alignment: .leading, spacing: 26) {
                    row(0, "backup", L("setup2.stepBackup"), L("first.backupSub"))
                    row(1, "plugin", L("setup2.stepPlugin"), L("first.pluginSub"))
                    row(2, "check", L("setup2.stepCheck"), L("first.checkSub"))
                }
                .fixedSize(horizontal: false, vertical: true).frame(width: 420, alignment: .leading)
            }
        }
    }

    /// One thing it does: pale until it is through, then dark with a green tick; where it failed a red cross, and what went wrong under it.
    private func row(_ i: Int, _ key: String, _ title: String, _ sub: String) -> some View {
        let bad = failedStep == key, ok = i < through, now = installing && i == through
        return HStack(alignment: .top, spacing: 14) {
            ZStack {
                if ok { Image(systemName: "checkmark.circle.fill").foregroundStyle(Color.csGreen).transition(.scale(scale: 0.6).combined(with: .opacity)) }
                else if bad { Image(systemName: "xmark.circle.fill").foregroundStyle(Color.csRed) }
                else if now { Spinner(size: .small) }
                else { Circle().strokeBorder(Color.cloneMark, lineWidth: 1.5).frame(width: 22, height: 22) }
            }
            .font(.system(size: 22)).frame(width: 24, height: 36)
            VStack(alignment: .leading, spacing: 5) {
                Text(title).wake(24, 36, .semibold, track: -0.3).opacity(ok || bad || now ? 1 : 0.5)
                Text(Fmt.noOrphan(bad ? installError ?? sub : sub)).wake(16, 24).foregroundStyle(bad ? Color.csRedText : Color.csFaint)
            }
        }
        .animation(CloneMotion.move, value: through)
        .accessibilityElement(children: .combine)
    }

    /// For those who want to know: the file, the copy of it, the commands.
    private var changes: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text(L("apd1.changesTitle")).wake(22, 30, .semibold)
            VStack(alignment: .leading, spacing: 6) {
                Text(verbatim: plan["settings"].string.map { "settings: " + $0 } ?? "~/.claude/settings.json")
                if let b = plan["backup"].string { Text(verbatim: "backup: " + b) }
                Text(verbatim: "claude plugin marketplace add …/CouchShip.app/Contents/Resources/plugin")
                Text(verbatim: "claude plugin install couchship@couchship-local")
                Text(verbatim: "hooks.PermissionRequest += couchship-core hook")
            }
            .font(.system(size: 13, design: .monospaced)).foregroundStyle(Color.csSecondary).textSelection(.enabled)
            Text(Fmt.noOrphan(L("setup2.safe"))).wake(16, 24).foregroundStyle(Color.csFaint).padding(.top, 8)
            // Windows already open: said once, plainly; the home page says it again when there are any.
            Text(Fmt.noOrphan(L("setup2.reopen"))).wake(16, 24).foregroundStyle(Color.csFaint)
        }
        .fixedSize(horizontal: false, vertical: true).frame(width: 420, alignment: .leading)
    }

    private func fetchPlan() async -> JSON {
        guard let body = try? JSONSerialization.data(withJSONObject: ["type": "installPlan"]),
              let r = try? await store.client.action(json: body),
              let data = try? JSONSerialization.data(withJSONObject: r["result"] ?? [:]) else { return .null }
        return (try? UIState.decoder.decode(JSON.self, from: data)) ?? .null
    }

    private func install() {
        guard !installing else { return }
        withAnimation(CloneMotion.move) {
            showChanges = false
            installing = true
            through = 0
            installError = nil
            failedStep = nil
        }
        Task {
            let body = try? JSONSerialization.data(withJSONObject: ["type": "install"])
            let r = try? await store.client.action(json: body ?? Data())
            let keys = ["backup", "plugin", "check"]
            if (r?["ok"] as? Bool) != true {
                let steps = ((r?["result"] as? [String: Any])?["steps"] as? [[String: Any]]) ?? []
                let bad = (steps.first { ($0["ok"] as? Bool) == false }?["step"] as? String) ?? "plugin"
                // The core's step names in plain words (the raw 「marketplace」 was shown).
                let key = ["backup": "backup", "marketplace": "plugin", "plugin": "plugin", "hook": "plugin", "check": "check"][bad] ?? "plugin"
                withAnimation(CloneMotion.move) {
                    through = keys.firstIndex(of: key) ?? 0
                    failedStep = key
                    installError = L("setup2.failed_" + key)
                    installing = false
                }
            } else {
                // All done, in one answer: ticked one after the other, so that what was done is seen before the next page.
                for i in 1...keys.count {
                    withAnimation(CloneMotion.move) { through = i }
                    try? await Task.sleep(for: .milliseconds(Motion.reduce ? 200 : 450))
                }
                try? await Task.sleep(for: .milliseconds(500))
                withAnimation(CloneMotion.move) { installing = false }
            }
        }
    }

    // ------------------------------------------------------------------ 2. the phone

    private func phone(_ p: PairingState, _ screen: String) -> some View {
        FirstFrame(of: "phone", step: 2, title: L("first.phone"), sub: L("first.phoneSub"),
                   other: (L("setup2.noPhone"), { withAnimation(CloneMotion.move) { localDone = true } })) {
            FirstPhone(store: store, p: p, screen: screen)
        }
    }

    // ------------------------------------------------------------------ 3. Done

    /// Which phone joined whose account (or none), the four switches said plainly — nothing is set and no system dialog comes until
    /// “Start using” —, then “Start using” or “Start a first task”. “Not yours? Disconnect” stays beside whose account it is.
    private func done(_ p: PairingState, phone: Bool) -> some View {
        // Whose account this computer is in now, plainly: whoever scanned the code decides that.
        let email = p.joinedEmail.flatMap { $0.isEmpty ? nil : $0 }
        let sub = !phone ? L("first.local") : email.map { L("first.joined %@", $0) } ?? PairText.connected(email: nil, phone: p.joinedPhone)?.title
        return FirstFrame(of: "done", step: 3, title: L("setup2.doneTitle"), sub: sub,
                          go: phone ? (L("first.next"), busy, { finish(phone: true, next: "clone") }) : (L("setup2.go"), busy, { finish(phone: false, next: "decide") }),
                          other: (L("setup2.firstTask"), { if !busy { finish(phone: phone, next: "new") } }),
                          undo: phone ? (L("setup2.notMe"), { closeJoined("notMe") }) : nil) {
            VStack(alignment: .leading, spacing: 0) {
                switchRow($wantLogin, L("setup2.login"), L("setup2.loginSmall"), first: true)
                switchRow($wantUpdates, L("setup2.updates"), L("setup2.updatesSmall"))
                switchRow($wantNotes, L("setup2.notes"), L(phone ? "first.notes" : "setup2.notesSmall"))
                switchRow($wantDaily, L("setup2.daily"), L("setup2.dailySmall"))
                // The account's other phones, to let them use this computer too.
                if phone, !p.others.isEmpty {
                    Text(L("apd4.othersTitle")).wake(19, 26, .semibold, track: -0.2).padding(.top, 30)
                    ForEach(p.others) { o in
                        switchRow(Binding(get: { o.checked }, set: { act(store, ["type": "toggleOther", "phoneId": o.id, "checked": $0]) }), o.label, PairText.lastSeen(o.lastSeen), first: o.id == p.others.first?.id)
                    }
                    Text(Fmt.noOrphan(L("apd4.othersSmall"))).wake(14, 20).foregroundStyle(Color.csFaint).padding(.top, 6)
                }
            }
            .fixedSize(horizontal: false, vertical: true).frame(width: 420, alignment: .leading)
        }
    }

    private func switchRow(_ on: Binding<Bool>, _ title: String, _ small: String, first: Bool = false) -> some View {
        VStack(spacing: 0) {
            if !first { Rectangle().fill(Color.csText.opacity(0.08)).frame(height: 0.5) }
            HStack(spacing: 18) {
                VStack(alignment: .leading, spacing: 3) {
                    Text(title).wake(19, 26, .semibold, track: -0.2)
                    Text(Fmt.noOrphan(small)).wake(15, 22).foregroundStyle(Color.csFaint)
                }
                .fixedSize(horizontal: false, vertical: true)
                Spacer(minLength: 0)
                Toggle(isOn: on) { Text(title) }.toggleStyle(WakeSwitch())
            }
            .padding(.vertical, 15)
        }
    }

    /// “Next”: the switches put into effect now (each one only as chosen), then waking the clone (AppDelegate.wakeFirst). Without a phone
    /// there is none: “Start using”, the home page. “Start a first task”: the new task page. No mini window and no “Update automatically from now on?” card after it: both were answered here.
    private func finish(phone: Bool, next: String) {
        UserDefaults.standard.set(next, forKey: "couchship.setup.next")
        route.waking = next == "clone"
        UpdateState.shared.onAuto(wantUpdates)
        if !wantLogin { LoginItem.chosen() }
        if wantNotes { UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound]) { _, _ in } }
        if wantDaily {
            Task {
                // A new install has them on already: `first` asks for the first batch now.
                let on = try? JSONSerialization.data(withJSONObject: ["type": "setDaily", "on": true, "first": true])
                let r = try? await store.client.action(json: on ?? Data())
                // No conversation records kept: kept 30 days too, as the Mac's own “Keep 30 days of history and turn on”.
                if (r?["ok"] as? Bool) != true {
                    let again = try? JSONSerialization.data(withJSONObject: ["type": "setDaily", "on": true, "records_days": 30, "first": true])
                    _ = try? await store.client.action(json: again ?? Data())
                }
            }
        } else {
            // Turned off here: the core starts a new install with them on.
            act(store, ["type": "setDaily", "on": false])
        }
        if phone { closeJoined("finishJoin") } else { act(store, ["type": "phoneLater"]) }
    }

    private func closeJoined(_ type: String) {
        guard !busy else { return }
        busy = true
        Task {
            await actUntilTaken(store, type)
            busy = false
        }
    }

    // ------------------------------------------------------------------ removed on the phone, or the account is gone

    private var removed: some View {
        FirstFrame(of: "removed", title: L("apdm6.title"), sub: L("apdm6.gone"), go: (L("apdm6.relink"), false, { act(store, ["type": "relink"]) })) {
            FirstLines(lines: [(L("first.removedWhy"), L("first.removedWhySub")), (L("first.removedStill"), L("first.removedStillSub")), (L("first.removedAgain"), L("first.removedAgainSub"))])
        }
    }
}

/// The right side of Connect phone: “Is OpenPeas on your phone?”, with the code to get the app right there for who has not, then the code to connect.
private struct FirstPhone: View {
    let store: StateStore
    let p: PairingState
    let screen: String
    @AppStorage("couchship.phone.hasApp") private var hasApp = false
    @State private var step: PhoneConnectFlow.Step? = Arg.value("-CouchShipPhoneStep").flatMap(PhoneConnectFlow.Step.init(rawValue:))   // screenshots
    @State private var ownServer = false
    private var now: PhoneConnectFlow.Step { step == .get ? .ask : step ?? (hasApp ? .code : .ask) }

    var body: some View {
        Group {
            if now == .code { code } else { ask }
        }
        .fixedSize(horizontal: false, vertical: true).frame(width: 420, alignment: .leading)
        .id(now)
        .transition(.asymmetric(insertion: .opacity.combined(with: .offset(y: Motion.reduce ? 0 : 10)), removal: .opacity))
        .animation(CloneMotion.move, value: now)
    }

    private func title(_ t: String) -> some View { Text(t).wake(27, 36, .semibold, track: -0.3).accessibilityAddTraits(.isHeader) }

    private var ask: some View {
        VStack(alignment: .leading, spacing: 0) {
            title(L("phone.ask"))
            card(L("phone.yes"), L("first.yesSub")) { hasApp = true; step = .code }.padding(.top, 26)
            missing.padding(.top, 16)
        }
    }

    /// “Not yet”: nothing to press, a code on the card (owner, 2026-12-14). It is the code to connect, not one for the download page
    /// (owner, 2026-12-17): the phone's camera without the app opens the website to get it, and once signed in the app's own scanner
    /// connects with the very same code. A download-only code here left people who had just installed the app scanning it from the app
    /// and getting "not an OpenPeas code". The download page only while the code is still being made or can't be made.
    private var missing: some View {
        HStack(spacing: 20) {
            VStack(alignment: .leading, spacing: 5) {
                Text(L("phone.no")).wake(21, 28, .semibold, track: -0.2)
                Text(Fmt.noOrphan(L("first.noSub"))).wake(15, 22).foregroundStyle(Color.csFaint).fixedSize(horizontal: false, vertical: true)
            }
            Spacer(minLength: 0)
            // 160, not the download code's 132: the code to connect is ~375 characters, a denser code than the short download address.
            QRView(text: p.codeLink ?? PhoneSteps.download, size: 160)
        }
        .padding(.leading, 24).padding(.trailing, 14).padding(.vertical, 14).frame(maxWidth: .infinity, alignment: .leading)
        .modifier(CloneBlock(on: false)).disabled(true)
    }

    private func card(_ t: String, _ sub: String, _ tap: @escaping () -> Void) -> some View {
        Button { withAnimation(CloneMotion.move, tap) } label: {
            VStack(alignment: .leading, spacing: 5) {
                Text(t).wake(21, 28, .semibold, track: -0.2)
                Text(Fmt.noOrphan(sub)).wake(15, 22).foregroundStyle(Color.csFaint)
            }
            .padding(.horizontal, 24).padding(.vertical, 18).frame(maxWidth: .infinity, alignment: .leading).contentShape(Rectangle())
        }
        .buttonStyle(.plain).modifier(CloneBlock(on: false))
    }

    private var code: some View {
        VStack(alignment: .leading, spacing: 0) {
            title(L("phone.scanTitle"))
            PhoneCode(store: store, p: p, scanned: screen == "APD4").padding(.top, 24).padding(.leading, -2)
            if ownServer {
                ServerBox(store: store) { withAnimation(CloneMotion.move) { ownServer = false } }.padding(.top, 18)
            } else {
                HStack(spacing: 14) {
                    CloneLink(title: L("phone.backNoApp")) { withAnimation(CloneMotion.move) { hasApp = false; step = .ask } }
                    CloneLink(title: L("apd3.ownServer")) { withAnimation(CloneMotion.move) { ownServer = true } }
                }
                .padding(.leading, -10).padding(.top, 14)
            }
        }
    }
}
