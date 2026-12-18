// The menu bar app:
// - the menu bar icon (NSStatusItem, the line icon assets/icon/menubar/menubar.svg) with the count
//   of cards waiting beside it;
// - left click: the mini window, a popover that closes on a click elsewhere and on Esc; it never
//   opens by itself, except once after pairing with the first-time hint;
// - right click: open the main window, new task, settings…, quit CouchShip;
// - the main window: an ordinary window; while it is open the app shows in the Dock;
// - system notifications for new cards: which task, what it waits for and the question or the
//   command's steps in plain words (never the command itself); the mini window's buttons on it;
//   a click opens the card (in the mini window when it can be answered there, else the main window).

import AppKit
import Observation
import os
import ServiceManagement
import SwiftUI
import UserNotifications

@MainActor
final class AppDelegate: NSObject, NSApplicationDelegate, NSWindowDelegate, NSPopoverDelegate, UNUserNotificationCenterDelegate {
    let store = StateStore(client: CoreClient(socketPath: CoreClient.defaultSocket(), version: CoreClient.appVersion))
    /// Draws what the clone makes for someone, when the core asks.
    private lazy var snapshots = SnapshotRenderer(client: store.client)
    let mini = MiniSelection()
    let route = MainRoute()
    private var updater: AppUpdater?
    private var item: NSStatusItem!
    private let popover = NSPopover()
    private var main: NSWindow?
    /// Set by “Quit CouchShip”: the quit that follows goes through.
    private var quitting = false
    private var lastScreen = ""
    private var notified: Set<String> = []
    static let hintKey = "couchship.hint.menubar.done"

    func applicationDidFinishLaunching(_ note: Notification) {
        // Not in Applications: offer to move there first.
        if MoveToApplications.offerIfNeeded() { return }
        NSApp.setActivationPolicy(.accessory)
        // Nothing of ours is open yet: each says so when it shows.
        (Seen.shared.main, Seen.shared.mini) = (false, false)
        item = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
        if let b = item.button {
            b.image = MenuBarIcon.image
            b.imagePosition = .imageLeading
            b.target = self
            b.action = #selector(clicked(_:))
            b.sendAction(on: [.leftMouseUp, .rightMouseUp])
            b.setAccessibilityLabel("OpenPeas")
        }
        popover.behavior = .transient
        popover.delegate = self
        // Settings › General › Display: the picked look for every window; the mini window takes the menu bar's
        // look unless told, so it follows each pick too.
        AppLook.apply()
        popover.appearance = NSApp.appearance
        NotificationCenter.default.addObserver(forName: AppLook.changed, object: nil, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated { self?.popover.appearance = NSApp.appearance }
        }
        // The system's own pop-up: fading in under the icon, growing a little;
        // growing and shrinking with what it shows.
        popover.animates = true
        popover.contentSize = NSSize(width: MiniMetrics.width, height: 300)
        let nav = MiniNav(
            answer: { [weak self] c, choice, reason in
                var a: [String: Any] = ["type": "answerCard", "card_id": c.id, "choice": choice]
                if let reason { a["reason"] = reason }
                self?.store.act(a)
            },
            open: { [weak self] page, task, card in self?.openMain(page: page, task: task, card: card) },
            person: { [weak self] peer, sub in
                // A person's card in the menu-bar window: the main window, on that matter.
                self?.openMain(page: "people", task: nil, card: nil)
                self?.route.openPerson(peer, sub: sub)
            },
            dismissHint: { [weak self] in
                UserDefaults.standard.set(true, forKey: Self.hintKey)
                self?.mini.hint = false
            })
        popover.contentViewController = NSHostingController(rootView: MiniView(store: store, sel: mini, nav: nav, onHeight: { [weak self] h in
            guard let self, abs(self.popover.contentSize.height - h) > 0.5 else { return }
            self.popover.contentSize = NSSize(width: MiniMetrics.width, height: h)
        }))
        let center = UNUserNotificationCenter.current()
        center.delegate = self
        // No system dialog at launch, before any window: a new install is asked on “Done”, with
        // a line saying why; one set up before keeps what it answered then.
        if UserDefaults.standard.bool(forKey: Self.hintKey) { center.requestAuthorization(options: [.alert, .sound]) { _, _ in } }
        // A real install: the bundled core, started when none runs and in place of one an update left
        // behind (a development run sets COUCHSHIP_DATA_DIR and brings its own core).
        Task { @MainActor in
            // One of another version: this is the first start after an update. The version before may
            // not have left `reopenKey`, so the window is opened from here too.
            if await CoreKeeper.ensure(store.client) == .otherVersion, main == nil { openMainAction() }
        }
        store.start()
        snapshots.start()
        HandOver.shared.start(store)
        Terminals.shared.homeIsTerminal = { [store] in store.ui.settings["home"].string == "terminal" }
        observe()
        let args = ProcessInfo.processInfo.arguments
        // Automatic updates; a test run can check at once with -CouchShipCheckUpdate.
        updater = AppUpdater(state: UpdateState.shared, store: store)
        updater?.start()
        if args.contains("-CouchShipCheckUpdate") {
            DispatchQueue.main.asyncAfter(deadline: .now() + 2) { [weak self] in self?.updater?.check() }
        }
        // Tests: `-CouchShipLoginItem on|off` registers or removes the login item, prints the
        // system's status and quits (settings › General).
        if let v = Arg.value("-CouchShipLoginItem") {
            let err = LoginItem.set(v == "on")
            print("login item:", v, "status:", SMAppService.mainApp.status.rawValue, "error:", err ?? "none")
            exit(0)
        }
        // Screenshots: light or dark whatever the system is.
        if let i = args.firstIndex(of: "-CouchShipAppearance"), i + 1 < args.count {
            NSApp.appearance = NSAppearance(named: args[i + 1] == "dark" ? .darkAqua : .aqua)
            popover.appearance = NSApp.appearance
        }
        CloneWindow.shared.shown = { [weak self] in self?.inDock() }
        CloneWindow.shared.gone = { [weak self] in
            guard let self else { return }
            if fromFirstRun {
                fromFirstRun = false
                openMain(page: "decide", task: nil, card: nil)
            } else if main?.isVisible != true { NSApp.setActivationPolicy(.accessory) }
            // Held back while it was open.
            showUpdateCard(UpdateState.shared.phase)
        }
        CloneWindow.shared.home = { [weak self] in if self?.main?.isVisible != true { self?.openMain(page: "decide", task: nil, card: nil) } else { self?.main?.makeKeyAndOrderFront(nil) } }
        if args.contains("-CouchShipOpenMain"), Arg.value("-CouchShipPage") == "clone" {
            CloneDoor.open(store, route)
        } else if args.contains("-CouchShipOpenMain") {
            openMain(page: Arg.value("-CouchShipPage") ?? "decide", task: Arg.value("-CouchShipTask"),
                     card: Arg.value("-CouchShipSelect"))
            // Screenshots: an explain screen, an update card, the phone dialog closed (its card shows).
            if let k = Arg.value("-CouchShipExplain") { route.overlay = k }
            route.peopleFromArgs()
            if args.contains("-CouchShipAskHidden") { route.askHidden = MainRoute.anyAsk }
            switch Arg.value("-CouchShipUpdate") {
            case "ask": UpdateState.shared.phase = .ask
            case "new": UpdateState.shared.phase = .available("1.0.1")
            case "updating": UpdateState.shared.phase = .updating
            case "fail": UpdateState.shared.phase = .failed
            default: break
            }
            if let size = Arg.value("-CouchShipSize")?.split(separator: "x").compactMap({ Double($0) }), size.count == 2 {
                main?.setContentSize(NSSize(width: size[0], height: size[1]))
            }
        } else if AppUpdater.takeReopen() {
            // Opened again by an update, which was asked for in the main window: back to it. With the
            // menu bar icon alone it looks as if CouchShip had not come back.
            openMainAction()
        } else {
            // Started without the main window: what a main window of an earlier run left with the
            // core (a task's detail and changes) goes.
            store.act(["type": "closeMain"])
        }
        if args.contains("-CouchShipOpenMini") {
            if args.contains("-CouchShipHint") { mini.hint = true }
            DispatchQueue.main.asyncAfter(deadline: .now() + 1.5) { [weak self] in
                guard let self else { return }
                self.mini.reset()
                self.mini.applyArgs(self.store.ui)
                self.showMini(fresh: false)
            }
        }
    }

    /// Follows the state: the count beside the icon, notifications, the first time after pairing.
    private func observe() {
        withObservationTracking {
            // Cards waiting, and a new phone asking to use this computer.
            let text: String? = if case .up = store.link { CoreState.badgeText(store.ui.decideCount) } else { nil }
            item.button?.title = text.map { " " + $0 } ?? ""
            item.button?.setAccessibilityLabel(text.map { L("menubar.a11yN %@", $0) } ?? "OpenPeas")
            pop(store.ui)
            ringPeople(store.ui)
            FirstSteps.note(store.ui)
            hotkey(Prefs(store.ui.settings).hotkey)
            firstTime(store.ui.screen)
            if case .up = store.link { LoginItem.turnOnOnce(store, screen: store.ui.screen) }
            setupAndAsk(store.ui)
            showUpdateCard(UpdateState.shared.phase)
        } onChange: { [weak self] in
            Task { @MainActor in self?.observe() }
        }
    }

    /// The update cards are in the main window: a card to answer brings it up.
    private func showUpdateCard(_ p: UpdateState.Phase) {
        guard !CloneWindow.shared.isOpen else { return }
        switch p {
        case .ask, .available, .failed:
            if main?.isVisible != true { openMain(page: route.page, task: route.task, card: route.card) }
        default: break
        }
    }

    /// Not paired yet: the first-run screens are in the main window, opened by itself;
    /// a new phone asking (APN3) brings the window to the front.
    private var askShown: String?
    private func setupAndAsk(_ s: UIState) {
        if s.screen.hasPrefix("APD") || s.screen == "checking" {
            if main?.isVisible != true { openMain(page: "decide", task: nil, card: nil) }
        }
        let ask = AskState(raw: s.ask)
        if ask.present, ask.id != askShown {
            askShown = ask.id
            openMain(page: route.page, task: route.task, card: route.card)
        }
    }

    /// Pairing done (a pairing screen, then the mini window): opens the mini window once, with the
    /// hint.
    private func firstTime(_ screen: String) {
        defer { lastScreen = screen }
        guard screen == "mini" else { return }
        // Through “Done”: the switches answered there, the menu-bar line said there. The main window
        // opens where “Start using” / “Start a first task” said, with no mini window and no update card at the same moment.
        // Connected again on a computer that had been through it once (the hint was shown): the same, or it would wait for nothing.
        if let next = UserDefaults.standard.string(forKey: "couchship.setup.next") {
            UserDefaults.standard.removeObject(forKey: "couchship.setup.next")
            UserDefaults.standard.set(true, forKey: Self.hintKey)
            // “Start a first task”: the computer's projects to pick from (the latest one picked), the words already
            // written in the box, one click on “Send” starts it; going anywhere else skips it.
            if next == "new" { route.draft = NewTaskDraft(text: L("setup2.firstAsk"), project: nil) }
            if next == "clone" { return wakeFirst() }
            openMain(page: next, task: nil, card: nil)
            return
        }
        guard lastScreen.hasPrefix("APD"), !UserDefaults.standard.bool(forKey: Self.hintKey) else { return }
        mini.hint = true
        showMini()
        // “Update automatically from now on?” once, after pairing (UpdateAsk).
        updater?.askOnce()
    }

    /// Straight from the first run to waking the clone, in its own window where the main one was; that one comes when this is done or put
    /// off. No clone to wake (it lives on another computer, is awake already) or not heard of in a while: the home page.
    private var fromFirstRun = false
    private func wakeFirst() {
        route.waking = true
        Task { @MainActor in
            if await Self.canWake(store) {
                fromFirstRun = true
                CloneDoor.open(store, route)
                main?.close()
                route.waking = false
            } else {
                route.waking = false
                openMain(page: "decide", task: nil, card: nil)
            }
        }
    }
    /// Once the core says there is one; `tries` quarters of a second.
    static func canWake(_ store: StateStore, tries: Int = 60) async -> Bool {
        var c = CloneState(store)
        for _ in 0..<tries where !c.there {
            try? await Task.sleep(for: .milliseconds(250))
            c = CloneState(store)
        }
        return c.there && !c.elsewhere && !c.awake
    }

    /// The global shortcut from settings: pressing it is the same as clicking the icon.
    private var hotkeyText: String??
    private func hotkey(_ text: String?) {
        guard hotkeyText != .some(text) else { return }
        hotkeyText = .some(text)
        HotkeyCenter.shared.action = { [weak self] in self?.toggleMini() }
        HotkeyCenter.shared.set(text.flatMap(Hotkey.init(text:)))
    }

    /// One system notification per new card the core lists (`notify`); none
    /// when settings › notifications is off (still marked as shown).
    private func pop(_ s: UIState) {
        let on = Prefs(s.settings).notifications
        let center = UNUserNotificationCenter.current()
        for n in s.notify where !notified.contains(n.id) {
            notified.insert(n.id)
            guard on else { store.act(["type": "notified", "id": n.id]); continue }
            let card = s.mini.cards.first { $0.id == n.cardId }
            let t = Notifier.text(n, card: card, task: card.flatMap { c in s.mini.tasks.first { $0.id == c.taskId } })
            let c = UNMutableNotificationContent()
            c.title = t.title
            c.subtitle = t.subtitle
            c.body = t.body
            c.userInfo = ["card": n.cardId]
            if !t.actions.isEmpty { c.categoryIdentifier = category(n.id, t.actions) }
            let req = UNNotificationRequest(identifier: n.id, content: c, trigger: nil)
            if t.actions.isEmpty { center.add(req) } else { pending.append(req) }
            shown[n.id] = n.cardId
            store.act(["type": "notified", "id": n.id])
        }
        flushCategories()
        let open = Set(s.mini.cards.filter(\.isOpen).map(\.id))
        // Answered somewhere else (phone, mini window, the window itself): its notification and its
        // buttons go.
        let gone = shown.filter { !open.contains($0.value) }.map(\.key)
        if !gone.isEmpty {
            center.removeDeliveredNotifications(withIdentifiers: gone)
            gone.forEach { shown[$0] = nil }
        }
        // An answer clicked on a notification that did not reach the window: say so, since the
        // mini window that would show “Not sent” is closed.
        for id in answeredOnNote {
            guard let c = s.mini.cards.first(where: { $0.id == id }), !c.isGone else {
                answeredOnNote.remove(id); continue
            }
            guard c.sending == .unsent else { continue }
            answeredOnNote.remove(id)
            let u = UNMutableNotificationContent()
            u.title = s.mini.tasks.first { $0.id == c.taskId }.map(CardText.from) ?? "OpenPeas"
            u.subtitle = L("notify.unsent")
            u.body = L("notify.unsentBody")
            u.userInfo = ["card": id]
            center.add(UNNotificationRequest(identifier: "unsent." + id, content: u, trigger: nil))
        }
    }

    /// Contacts' notifications: their own class, the same switch.
    private func ringPeople(_ s: UIState) {
        let front = main?.isKeyWindow == true && NSApp.isActive && route.page == "people" ? route.peer : nil
        let c = s.clone
        let cloneOnline = c["online"].bool ?? (c["state"].string == "online")
        if !peopleCategories {
            peopleCategories = true
            PeopleBell.shared.checkAllowed()
            PeopleBell.shared.categories.forEach { categories[$0.identifier] = $0 }
            UNUserNotificationCenter.current().setNotificationCategories(Set(categories.values))
        }
        PeopleBell.shared.follow(PeopleState(s.people), store: store, notificationsOn: Prefs(s.settings).notifications,
                                 cloneOnline: cloneOnline, openInFront: front)
    }
    private var peopleCategories = false

    /// Notifications that carry buttons wait until their buttons are registered.
    private var pending: [UNNotificationRequest] = []
    private var categories: [String: UNNotificationCategory] = [:]
    /// Notification id → card id, while it is on screen.
    private var shown: [String: String] = [:]
    private var answeredOnNote: Set<String> = []

    /// One category per notification: a question's answers are its own buttons.
    private func category(_ id: String, _ actions: [NoteText.Action]) -> String {
        let key = "card." + id
        let acts = actions.map { UNNotificationAction(identifier: $0.id, title: $0.title, options: $0.destructive ? [.destructive] : []) }
        categories[key] = UNNotificationCategory(identifier: key, actions: acts, intentIdentifiers: [])
        return key
    }

    private func flushCategories() {
        guard !pending.isEmpty else { return }
        let center = UNUserNotificationCenter.current()
        // Only those still on screen keep their buttons registered.
        let live = Set(shown.keys.map { "card." + $0 })
        categories = categories.filter { live.contains($0.key) || $0.key.hasPrefix("people.") }
        center.setNotificationCategories(Set(categories.values))
        let reqs = pending
        pending = []
        // The system takes the categories asynchronously: read them back before showing.
        Task { @MainActor in
            _ = await center.notificationCategories()
            for r in reqs { try? await center.add(r) }
        }
    }

    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse) async {
        let card = response.notification.request.content.userInfo["card"] as? String
        let action = response.actionIdentifier
        let note = PeopleBell.Click(response)
        await MainActor.run {
            // A contact's: replied on it, or the main window opened on that conversation (there is
            // no conversation in the mini window).
            if PeopleBell.shared.clicked(note, store: self.store, open: { peer in
                self.openMain(page: "people", task: nil, card: nil)
                if !peer.isEmpty { self.route.openPerson(peer) }
            }) { return }
            self.noteClicked(action, card: card)
        }
    }

    /// A button on a notification answers the card as the mini window's would; anything else
    /// (the notification itself) opens the card.
    func noteClicked(_ action: String, card: String?) {
        if action == UNNotificationDismissActionIdentifier { return }
        if action.hasPrefix(Notifier.answerPrefix), let id = card,
           store.ui.mini.cards.contains(where: { $0.id == id && $0.isOpen }) {
            store.act(["type": "answerCard", "card_id": id, "choice": String(action.dropFirst(Notifier.answerPrefix.count))])
            answeredOnNote.insert(id)
            return
        }
        openCard(card)
    }

    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification) async -> UNNotificationPresentationOptions {
        [.banner, .sound]
    }

    /// A notification clicked: with the main window open, Home
    /// goes to that card there; else the mini window opens on it, in place or on its own page when it
    /// needs its full text. Answered meanwhile: to the latest.
    func openCard(_ id: String?) {
        let card = id.flatMap { id in store.ui.mini.cards.first { $0.id == id } }
        if main?.isVisible == true, main?.isMiniaturized == false {
            openMain(page: "decide", task: nil, card: card?.id)
            return
        }
        mini.reset()
        if let card { mini.open(card, in: store.ui) }
        showMini(fresh: false)
    }

    /// For the tests of the two ways in.
    var miniShown: Bool { popover.isShown }
    func closeMain() { main?.close() }

    @objc private func clicked(_ sender: NSStatusBarButton) {
        if NSApp.currentEvent?.type == .rightMouseUp { showMenu() } else { toggleMini() }
    }

    private func toggleMini() {
        if Shell.clickOpensMain(screen: store.ui.screen, phoneLater: PairingState(store.ui.setup).phoneLater) { openMainAction(); return }
        if popover.isShown { popover.performClose(nil) } else { showMini() }
    }

    /// Opens the mini window as it usually is (nothing left open from last time);
    /// `fresh: false` keeps what the caller just set.
    func showMini(fresh: Bool = true) {
        guard let b = item?.button, !popover.isShown else { return }
        if fresh { mini.reset() }
        popover.show(relativeTo: b.bounds, of: b, preferredEdge: .minY)
        popover.contentViewController?.view.window?.makeKey()
        NSApp.activate()
    }

    /// What can be seen keeps refreshing; what cannot stops.
    /// Just opened: what was being gathered for a hidden app comes now.
    func popoverDidShow(_ notification: Notification) {
        Seen.shared.mini = true
        store.act(["type": "look"])
    }
    func popoverDidClose(_ notification: Notification) { Seen.shared.mini = false }
    func windowDidChangeOcclusionState(_ notification: Notification) {
        guard let w = notification.object as? NSWindow, w === main else { return }
        let seen = w.occlusionState.contains(.visible)
        if seen, !Seen.shared.main { store.act(["type": "look"]) }
        Seen.shared.main = seen
    }

    private func showMenu() {
        let m = NSMenu()
        m.addItem(withTitle: L("menu.openMain"), action: #selector(openMainAction), keyEquivalent: "").target = self
        m.addItem(withTitle: L("menu.newTask"), action: #selector(newTask), keyEquivalent: "").target = self
        m.addItem(withTitle: L("menu.settings"), action: #selector(settings), keyEquivalent: ",").target = self
        m.addItem(.separator())
        m.addItem(withTitle: L("menu.quit"), action: #selector(quit), keyEquivalent: "q").target = self
        item.menu = m
        item.button?.performClick(nil)
        item.menu = nil
    }

    /// Halfway through waking the clone, opening the app goes on with that: the home page used to come over it and cover the settings page.
    @objc func openMainAction() {
        guard !CloneWindow.shared.isOpen else { return CloneWindow.shared.front() }
        openMain(page: "decide", task: nil, card: nil)
    }
    @objc func newTask() { openMain(page: "new", task: nil, card: nil) }
    @objc func settings() { openMain(page: "settings", task: nil, card: nil) }
    /// “Connect Phone…”: the “Phone” page, which puts the question and the code up by itself.
    @objc func connectPhone() {
        openMain(page: "phone", task: nil, card: nil)
    }
    /// The standard About window: name, version, the company (Info.plist NSHumanReadableCopyright, as the
    /// website's footer writes it) and the website's address as a link (same as the phone's About).
    @objc func about() {
        let site = "openpeas.com"
        let center = NSMutableParagraphStyle()
        center.alignment = .center
        let credits = NSAttributedString(string: site, attributes: [
            .link: URL(string: "https://\(site)")!,
            .font: NSFont.systemFont(ofSize: NSFont.smallSystemFontSize),
            .paragraphStyle: center,
        ])
        NSApp.orderFrontStandardAboutPanel(options: [.credits: credits])
        NSApp.activate()
    }
    @objc func checkForUpdates() { UpdateState.shared.onCheck() }
    @objc func find() { openMain(page: "search", task: nil, card: nil) }
    /// Help = the website's FAQ, in all six languages like the legal pages (English at the root).
    @objc func openHelp() {
        let at = ["zh-Hans": "/zh", "ja": "/ja", "ko": "/ko", "fr": "/fr", "es": "/es"]
        let lang = AppLanguage.match(Bundle.main.preferredLocalizations)
        NSWorkspace.shared.open(URL(string: AboutPane.site + (at[lang] ?? "") + "/faq")!)
    }
    @objc func exportDiagnostics() { Diagnostics.export(store) }
    /// Quit = the UI and the background both stop; the phone shows the computer offline.
    @objc func quit() {
        quitting = true
        CoreLauncher.stopping()
        store.act(["type": "quit"])
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.3) { NSApp.terminate(nil) }
    }

    /// Opens the main window on a page; the mini window closes.
    func openMain(page: String, task: String?, card: String?) {
        popover.performClose(nil)
        route.go(page, task: task, card: card)
        if page == "decide" { route.land() }
        var a: [String: Any] = ["type": "openMain", "page": page]
        if let task { a["task_id"] = task }
        store.act(a)
        if let task, page == "task" { store.act(["type": "requestDetail", "task_id": task]) }
        if main == nil {
            let w = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1040, height: 680),
                             styleMask: [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView],
                             backing: .buffered, defer: false)
            w.title = "OpenPeas"
            w.titleVisibility = .hidden
            w.titlebarAppearsTransparent = true
            w.minSize = NSSize(width: 940, height: 600)   // 1040×680, at least 940×600
            w.isReleasedWhenClosed = false
            w.delegate = self
            let hc = NSHostingController(rootView: MainView(store: store, route: route))
            hc.sizingOptions = [.minSize]
            w.contentViewController = hc
            w.setContentSize(NSSize(width: 1040, height: 680))
            w.center()
            w.setAccessibilityIdentifier("main")
            main = w
            TerminalDock.shared.attach = { [weak self] in self?.attachTerminals() }
            // The first steps and the check at the start have the window to themselves; the terminals
            // come with the pages (DockedFrame).
            if !store.ui.screen.hasPrefix("APD"), store.ui.screen != "checking" { attachTerminals() }
        }
        inDock()
        TerminalDock.shared.mainOpened()
        main?.makeKeyAndOrderFront(nil)
        NSApp.activate()
    }

    private func inDock() {
        NSApp.setActivationPolicy(.regular)
        if NSApp.mainMenu?.items.count ?? 0 < 4 { AppMenu.install(target: self) }
    }

    /// The terminals beside the main window (TerminalDock), once, when its pages first show.
    private func attachTerminals() {
        guard let w = main, TerminalDock.shared.main == nil else { return }
        (w.contentViewController as? NSHostingController<MainView>)?.sizingOptions = []
        TerminalDock.shared.begin(main: w, store: store, route: route)
        Terminals.shared.picked = { [route] id in
            // The left's selection follows the tab, unless a detail is open there.
            if route.page == "tasks" || route.page == "task", route.task.map(Terminals.shared.has) ?? true { route.task = id }
        }
        Terminals.shared.start()
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { false }

    func windowWillClose(_ note: Notification) {
        if (note.object as? NSWindow) === main {
            TerminalDock.shared.mainClosed()
            if !CloneWindow.shared.isOpen { NSApp.setActivationPolicy(.accessory) }
            // Its page's data (a task's detail and changes) is not kept while nobody sees it.
            store.act(["type": "closeMain"])
            // Closed halfway through connecting a phone after “Use on this Mac first”: the same as “Not now”,
            // so the menu bar icon opens the mini window again (2026-11-23: it kept opening the
            // phone step instead).
            if Shell.closeMeansLater(screen: store.ui.screen, phoneLater: PairingState(store.ui.setup).phoneLater) {
                store.act(["type": "phoneLater"])
            }
        }
    }

    /// The Dock's “Quit” (the Dock icon is there only while the main window is open, so it reads
    /// as closing the window) closes the main window and CouchShip stays in the menu bar
    /// (quitting from the Dock left the background running with no menu bar icon).
    /// Quitting for real is “Quit CouchShip” in the menu bar icon's menu or the app menu, which
    /// stops the background too; logging out and shutting down go through.
    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        if !quitting, Shell.isDockQuit(NSAppleEventManager.shared().currentAppleEvent) {
            main?.close()
            return .terminateCancel
        }
        return .terminateNow
    }

    /// Opening the app again (Launchpad, the Dock) opens the main window: the fallback when the
    /// menu bar icon is hidden.
    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows: Bool) -> Bool {
        if CloneWindow.shared.isOpen { CloneWindow.shared.front(); return false }
        if main?.isVisible == true || main?.isMiniaturized == true { main?.makeKeyAndOrderFront(nil); return false }   // on the page it was
        openMainAction()
        return false
    }
}

/// Where the main window is: the page and what it is about.
@MainActor
@Observable
final class MainRoute {
    var page = "decide"
    var task: String?
    /// “Still running in the background” page (`bg`): where it was opened from, for “Back”.
    var bgFrom: (page: String, task: String?, pick: String?)?
    var card: String?
    /// What else is picked on Home: `task:<id>` (Fixed, one step left for you, running)
    /// or `sugg:<stable key>` (today's suggestions); a card picked there is `card`.
    var pick: String?
    /// An explain screen laid over the page (`explain:<kind>`), closing back to it.
    var overlay: String?
    /// The first run is over and the clone is about to be woken (FirstWaiting, AppDelegate.wakeFirst).
    var waking = false
    /// “Connect” on the home page's clone card: the phone connected, waking it goes on by itself.
    var wakeNext = false
    /// “Contact” (desktop-contacts.md): the person open, what is open over their conversation
    /// (`profile`), and “Add contact” open on top of the list. Kept while other pages show: coming back
    /// stays with the same person.
    var peer: String?
    var peopleSub: String?
    var peopleAdding = false
    /// “New friends” laid over the list's column.
    var peopleFriends = false
    func openPerson(_ id: String, sub: String? = nil) {
        if page != "people" { go("people") }
        peer = id
        peopleSub = sub
    }
    /// Screenshots: who is open on “Contact” and what over them (`-CouchShipPeer`, `-CouchShipPeopleSub`,
    /// `-CouchShipPeopleAdd`).
    func peopleFromArgs() {
        if let p = Arg.value("-CouchShipPeer") { peer = p }
        if let s = Arg.value("-CouchShipPeopleSub") { peopleSub = s }
        if Arg.has("-CouchShipPeopleAdd") { peopleAdding = true }
        if Arg.has("-CouchShipPeopleFriends") { peopleFriends = true }
    }
    /// Back one level: full handoff text / all exchanges → the matter → the conversation → the list.
    func closePerson() {
        if let sub = peopleSub, sub.hasPrefix("ask:"), sub.split(separator: ":").count > 2 {
            peopleSub = sub.split(separator: ":").prefix(2).joined(separator: ":")
        } else if peopleSub != nil { peopleSub = nil } else { peer = nil }
    }
    /// The level “Task” opens on (`stuck`: “See all ›” of “Fixed, one step left for you”); the page takes it once.
    var tasksView: String?
    /// What the new task page opens with (“Today”“Start”); the page takes it once.
    var draft: NewTaskDraft?
    /// The new task page, kept while other pages show (no “Cancel”, going away keeps
    /// what is written), and the start asked for and not answered yet.
    var newForm = NewTaskForm.open()
    var newOpening: String?
    /// A new task sent and not started yet: the task page shows it opening; why it could not.
    var openingNew: OpeningNew?
    var openingFail: OpeningFail?
    /// What was written while it opens: shown at once, said to the task in this order once
    /// the computer started it.
    var openingQueue: [String] = []
    /// A start given up while it opened (“Stop” there): its request, so the task is stopped if the computer started it.
    var openingDropped: String?
    /// The new phone's dialog closed (its `request_id`): its card stays in “Waiting on you” and opens it
    /// again. A new phone asking shows its dialog again.
    var askHidden: String?
    /// “Connected {phone name}” on the “Phone” page for a few seconds after a phone connected there.
    var phoneJoined: String?
    /// A task opened from a list of “What you did”: its name and project,
    /// for the page's title when the task is no longer in the task list.
    var taskHint: (id: String, name: String, project: String)?
    /// Tasks asked for from “What you did” that the computer no longer has (their record was cleared):
    /// their rows there are grey and open nothing.
    var goneTasks: Set<String> = []
    /// What “Today” had open when a task was opened from “What you did” (the number picked and the
    /// stretch): “Back” on a cleared task's page comes back to that list.
    var todayReturn: (picked: String?, period: String?)?
    /// A task whose usage was asked for from its message box: the usage page opens
    /// on it and “Back” comes back to where it was.
    private(set) var usageOf: String?
    private(set) var usageFrom: (page: String, task: String?, card: String?, pick: String?)?
    /// Just back from there: Home opens the same thing again over its list.
    var reopen = false
    /// Bumped when the main window is opened on Home from elsewhere (a notification, “Main window” in the
    /// mini window): the list goes to what it was opened on, else to the latest.
    private(set) var jump = 0
    func land() { jump += 1 }
    func openUsage(_ id: String) {
        let from = (page: page, task: task, card: card, pick: pick)
        go("usage")
        usageOf = id
        usageFrom = from
    }
    func usageTaken() { usageOf = nil }
    /// Back to the task the usage was opened from; false when it was not.
    func leaveUsage() -> Bool {
        guard let f = usageFrom else { return false }
        go(f.page, task: f.task, card: f.card)
        pick = f.pick
        reopen = true
        return true
    }
    /// “Still running in the background” as a page of its own (the popover was too small to decide from).
    func openBackground(_ id: String) {
        let from = (page: page, task: task, pick: pick)
        go("bg", task: id)
        bgFrom = from
    }
    /// Back to where “Still running in the background” was opened from.
    func leaveBackground() {
        let f = bgFrom ?? (page: "task", task: task, pick: nil)
        go(f.page, task: f.task)
        pick = f.pick
        reopen = f.pick != nil
    }
    static let anyAsk = "*"
    func askShown(_ ask: AskState) -> Bool { ask.present && askHidden != ask.id && askHidden != Self.anyAsk }
    func go(_ p: String, task t: String? = nil, card c: String? = nil) {
        if p.hasPrefix("explain:") {
            overlay = String(p.dropFirst("explain:".count))
            return
        }
        page = p
        tasksView = nil
        task = t
        card = c
        pick = nil
        usageOf = nil
        usageFrom = nil
        reopen = false
        if p != "task" && p != "today" { todayReturn = nil }
    }
}

extension UIState {
    /// What “Waiting on you” counts, the rail's badge and the menu bar's number: the cards waiting, and a
    /// new phone asking to use this computer.
    /// A contact's matters and requests waiting for me count too.
    var decideCount: Int { badge + (AskState(raw: ask).present ? 1 : 0) + personCards().cards.count }
}

/// What a system notification says and which buttons it carries.
struct NoteText: Equatable {
    struct Action: Equatable {
        var id: String
        var title: String
        var destructive = false
    }
    var title: String
    var subtitle: String
    var body: String
    var actions: [Action] = []
}

/// The system notification for a new card (say enough to know what it is about
/// without opening anything, and answer right on it what the mini window answers): the title says
/// which task of which project; the subtitle what it waits for; the body the question and its
/// answers, or what a command does in plain words, then what to do and what happens if nobody
/// does. Never the command itself nor the change (a shared screen must not show
/// them), so a command not recognised gets no “Allow” here.
enum Notifier {
    /// An action's id: `answer:<choice>` hands the choice to the window as the card's button does.
    static let answerPrefix = "answer:"
    /// The most answers a question shows as buttons; more, and it is answered in the mini window.
    static let maxOptions = 6

    static func text(_ n: Notify, card: Card?, task: TaskItem?) -> NoteText {
        guard let c = card, c.isOpen else {
            return NoteText(title: L("notify.title %@", n.taskName), subtitle: "", body: body(n.kind))
        }
        let name = task.map(CardText.from) ?? n.taskName
        let actions = c.answerHere == true ? actions(c) : []
        var lines = detail(c)
        // “Do at your computer” holds nothing up: what to do and why, and its “Got it” (no “if you don't answer, the window keeps waiting for you”).
        if c.atComputer == nil { lines.append(actions.isEmpty ? L("notify.howMain") : L("notify.howHere")) }
        return NoteText(title: name.isEmpty ? "OpenPeas" : name, subtitle: subtitle(c),
                        body: lines.filter { !$0.isEmpty }.joined(separator: "\n"), actions: actions)
    }

    /// What it waits for, one line.
    static func subtitle(_ c: Card) -> String {
        switch c.kind {
        case "permission":
            switch c.permKind {
            case "run": return L("notify.sub.run")
            case "edit": return L("notify.sub.edit %@", (c.file as NSString?)?.lastPathComponent ?? c.file ?? "")
            case "web":
                let host = c.url.flatMap { URL(string: $0)?.host }
                return host.map { L("notify.sub.webAt %@", $0) } ?? L("notify.sub.web")
            default: return L("notify.sub.tool %@", c.tool ?? "")
            }
        case "question":
            if c.atComputer != nil { return L("atComputer.tag") }
            return c.multi == true ? L("notify.sub.questionMulti") : c.freeText == true ? L("notify.sub.questionFree") : L("notify.question")
        case "plan": return L("notify.sub.plan")
        default: return body(c.kind == "release" ? "release" : "other")
        }
    }

    /// The lines that say what exactly: the question and its answers, a command's steps.
    static func detail(_ c: Card) -> [String] {
        switch c.kind {
        case "permission":
            switch c.permKind {
            case "run":
                guard let e = c.explain, e.impact != "unknown" else { return [L("notify.unknownCmd")] }
                let steps = e.steps.map(StepText.of)
                var out = [L("explain.impact." + CardText.known(e.impact))]
                if !steps.isEmpty { out.append(L("explain.one %@", steps.joined(separator: L("notify.sep")))) }
                if let more = e.more, more > 0 { out.append(L("notify.moreSteps %lld", Int64(more))) }
                return out
            case "edit":
                guard let a = c.add, let d = c.del else { return [] }
                return [L("notify.addDel %lld %lld", Int64(a), Int64(d))]
            default: return []
            }
        case "question":
            if let a = c.atComputer { return [a.what] + (a.why?.nonEmpty.map { [$0] } ?? []) }
            var out = [c.question ?? c.title ?? ""]
            let labels = (c.options ?? []).map(\.label)
            if !labels.isEmpty { out.append(L("notify.options %@", labels.joined(separator: L("notify.sep")))) }
            return out
        case "plan":
            return [c.title ?? ""]
        default: return []
        }
    }

    /// The buttons, for a card the mini window answers: Allow · Deny · Not sure, or the question's answers.
    static func actions(_ c: Card) -> [NoteText.Action] {
        let ch = c.choices ?? []
        switch c.kind {
        case "permission":
            // A command not recognised is only shown in full on the card: no “Allow” without it.
            let blind = c.permKind == "run" && (c.explain == nil || c.explain?.impact == "unknown")
            let risky = ["delete", "remote"].contains(c.explain?.impact ?? "")
            return ["allow", "deny", "explain"].filter { ch.contains($0) && !(blind && $0 == "allow") }
                .map { NoteText.Action(id: answerPrefix + $0, title: CardText.choice($0, card: c), destructive: $0 == "allow" && risky) }
        case "question":
            let opts = c.options ?? []
            guard c.multi != true, c.freeText != true, !opts.isEmpty, opts.count <= maxOptions else { return [] }
            return opts.map { NoteText.Action(id: answerPrefix + $0.id, title: $0.label) }
        default: return []
        }
    }

    /// The body when there is no card to say more from (the quota line, a card already gone).
    static func body(_ kind: String) -> String {
        switch kind {
        case "cmd": L("notify.cmd")
        case "question": L("notify.question")
        case "plan": L("notify.plan")
        case "edit": L("notify.edit")
        case "merge": L("merge.notify")
        case "release": L("notify.release")
        case "quota": L("notify.quota")
        default: L("notify.other")
        }
    }
}

/// The menu bar icon: the app icon (assets/icon/openpeas) as it is, in one color: its square, the
/// pea behind half as dark, the one in front let through, where they meet in between, the pod under a thin line. 18×18 points, its
/// sizes picked at 1× and 2×; a template image that follows the menu bar.
enum MenuBarIcon {
    static let image: NSImage = {
        let img = NSImage(size: NSSize(width: 18, height: 18), flipped: true) { _ in
            guard let c = NSGraphicsContext.current else { return false }
            func with(_ op: NSCompositingOperation? = nil, _ draw: () -> Void) {
                c.saveGraphicsState()
                if let op { c.compositingOperation = op }
                draw()
                c.restoreGraphicsState()
            }
            let all = NSRect(x: 0, y: 0, width: 18, height: 18), ink = NSColor.black, r = 3.75
            func pea(_ x: CGFloat) -> NSBezierPath { NSBezierPath(ovalIn: NSRect(x: x - r, y: 7.3 - r, width: 2 * r, height: 2 * r)) }
            let tile = NSBezierPath(roundedRect: all.insetBy(dx: 1, dy: 1), xRadius: 4.1, yRadius: 4.1), back = pea(6.6), front = pea(11.4)
            let pod = NSBezierPath()
            pod.move(to: NSPoint(x: 0, y: 8.2))
            pod.curve(to: NSPoint(x: 18, y: 8.2), controlPoint1: NSPoint(x: 5.4, y: 13), controlPoint2: NSPoint(x: 12.6, y: 13))
            pod.line(to: NSPoint(x: 18, y: 19))
            pod.line(to: NSPoint(x: 0, y: 19))
            pod.close()
            ink.setFill()
            tile.fill()
            with(.clear) { back.fill() }
            ink.withAlphaComponent(0.45).setFill()
            back.fill()
            with(.clear) { front.fill() }
            with {
                back.addClip()
                front.addClip()
                ink.withAlphaComponent(0.22).setFill()
                all.fill()
            }
            with(.clear) {
                pod.lineWidth = 1.2
                pod.stroke()
                pod.fill()
            }
            with {
                tile.addClip()
                ink.setFill()
                pod.fill()
            }
            return true
        }
        img.isTemplate = true
        return img
    }()
}

/// Launch arguments for screenshots and tests: `-Name value`.
/// The app's log (Console: subsystem com.couchship.mac).
enum Log {
    static let app = Logger(subsystem: "com.couchship.mac", category: "app")
}

/// The menu bar app's choices, kept apart so they can be tested.
enum Shell {
    /// Clicking the menu bar icon opens the main window instead of the mini window only while setup
    /// has to happen there first: Claude Code missing, CouchShip not added to it yet, or the phone
    /// steps when “Use on this Mac first” was never picked. After “Use on this Mac first” the mini window opens even
    /// halfway through “Connect” (2026-11-23).
    static func clickOpensMain(screen: String, phoneLater: Bool) -> Bool {
        if screen == "checking" || screen == "APD0" || screen == "APD1" { return true }
        return screen.hasPrefix("APD") && !phoneLater
    }

    /// Closing the main window halfway through “Connect” after “Use on this Mac first” means “Not now”.
    static func closeMeansLater(screen: String, phoneLater: Bool) -> Bool {
        phoneLater && (screen == "APD2" || screen == "APD3")
    }

    /// A quit sent by the Dock, not by logging out, restarting or shutting down. The sender is
    /// filled in by the system when the event arrives (logged, to check it on a real Mac).
    static func isDockQuit(_ e: NSAppleEventDescriptor?) -> Bool {
        guard let e else { return false }
        let reason = e.attributeDescriptor(forKeyword: AEKeyword(kAEQuitReason)) ?? e.paramDescriptor(forKeyword: AEKeyword(kAEQuitReason))
        let pid = e.attributeDescriptor(forKeyword: AEKeyword(keySenderPIDAttr))?.int32Value ?? 0
        let sender = pid > 0 ? NSRunningApplication(processIdentifier: pid)?.bundleIdentifier : nil
        let dock = isDockQuit(eventClass: e.eventClass, eventID: e.eventID, hasReason: reason != nil, sender: sender)
        Log.app.notice("quit asked by \(sender ?? "?", privacy: .public) (pid \(pid, privacy: .public)), reason \(reason != nil, privacy: .public): \(dock ? "close the main window" : "quit", privacy: .public)")
        return dock
    }

    static func isDockQuit(eventClass: AEEventClass, eventID: AEEventID, hasReason: Bool, sender: String?) -> Bool {
        eventClass == AEEventClass(kCoreEventClass) && eventID == AEEventID(kAEQuitApplication) && !hasReason
            && sender == "com.apple.dock"
    }
}

enum Arg {
    /// The layout sweep (LayoutSweepTests) sets a scenario's arguments here instead of launching.
    nonisolated(unsafe) static var override: [String]?
    private static var all: [String] { override ?? ProcessInfo.processInfo.arguments }
    static func value(_ name: String) -> String? {
        let a = all
        guard let i = a.firstIndex(of: name), i + 1 < a.count else { return nil }
        return a[i + 1]
    }
    static func has(_ name: String) -> Bool { all.contains(name) }
}

/// “Connect Phone…” only while there is no phone; every other item as it is.
extension AppDelegate: NSMenuItemValidation {
    func validateMenuItem(_ item: NSMenuItem) -> Bool {
        if item.action == #selector(connectPhone) { return PairingState(store.ui.setup).noPhone }
        return true
    }
}
