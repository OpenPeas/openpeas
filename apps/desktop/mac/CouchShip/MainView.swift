// The main window's frame: the window's warm background, the
// traffic lights on it, a narrow rail on the left (only it starts below the lights), the trouble
// banner across the top when something is wrong, and the page.

import SwiftUI

struct MainView: View {
    let store: StateStore
    let route: MainRoute

    var body: some View {
        // Only what the frame shows: a task changing does not draw the
        // whole window again, only the page that shows it.
        let s = store.view([.shell, .setup])
        if let min = s.banners.first(where: { $0.kind == "min_version" })?.min {
            // The server takes only a newer app: nothing else. “Update” runs the
            // update check, so the update cards (new version › Update now, Updating, Update failed) show on top.
            MinVersionPage(store: store, min: min, update: UpdateState.shared)
                .overlay { UpdateCard(store: store, update: UpdateState.shared) }
        } else if (s.screen.hasPrefix("APD") || s.screen == "checking")
                    && !PhoneSteps.onPage(screen: s.screen, phoneLater: PairingState(s.setup).phoneLater, page: route.page) {
            SetupView(store: store, route: route)
                .overlay { UpdateCard(store: store, update: UpdateState.shared) }
        } else if route.waking {
            FirstWaiting()
        } else {
            frame(s)
                // “Split off from “…”” and the “···” list open that task.
                .environment(\.openTask, TaskOpener { route.go("task", task: $0) })
                // People in tasks: “People ›” in a card's right-click menu, a click on a person opens their conversation, and with no contacts it goes to add one
                .environment(\.peopleStore, store)
                .environment(\.openPerson, { route.openPerson($0) })
                .environment(\.openMatter, { route.openPerson($0, sub: "ask:" + $1) })
                .environment(\.openAddContact, { route.go("people"); route.peopleAdding = true })
                .overlay {
                    let ask = AskState(raw: s.ask)
                    if route.askShown(ask) {
                        // Closing it (the ×, or a click beside it) only puts it away: its card in
                        // “Waiting on you” brings it back.
                        ZStack {
                            Color.black.opacity(0.18).ignoresSafeArea()
                                .contentShape(Rectangle())
                                .onTapGesture { route.askHidden = ask.id }
                            AskCard(store: store, ask: ask, email: PairingState(s.setup).accountEmail)
                                .overlay(alignment: .topTrailing) {
                                    Button { route.askHidden = ask.id } label: {
                                        Image(systemName: "xmark").font(.system(size: 12, weight: .bold))
                                            .foregroundStyle(Color.csSecondary)
                                            .frame(width: 28, height: 28).background(Circle().fill(Color.csChip))
                                    }
                                    .buttonStyle(.plain)
                                    .padding(14)
                                    .help(L("ask.hideHelp"))
                                    .accessibilityLabel(L("ask.hide"))
                                    .keyboardShortcut(.cancelAction)
                                }
                        }
                    } else if let k = route.overlay {
                        ExplainCard(store: store, kind: k, update: UpdateState.shared) { route.overlay = nil }
                    } else {
                        UpdateCard(store: store, update: UpdateState.shared)
                    }
                }
                .animation(Motion.move, value: route.overlay)
                .animation(Motion.move, value: UpdateState.shared.phase)
                .animation(Motion.move, value: route.askShown(AskState(raw: s.ask)))
                .onChange(of: s.screen, initial: true) { _, screen in phoneStep(screen) }
        }
    }

    /// The phone connected from the “Phone” page: done without the first run's “Done” (its switches were answered then), and
    /// “Connected {phone name}” on top of the page. Taken off the account: the page says so.
    private func phoneStep(_ screen: String) {
        let p = PairingState(store.ui.setup)
        if screen == "APDM6" {
            route.go("phone")
        } else if screen == "APD4", PhoneSteps.onPage(screen: screen, phoneLater: p.phoneLater, page: route.page) {
            let phone = p.joinedPhone
            route.go("phone")
            let wake = route.wakeNext
            route.wakeNext = false
            // Taken up by AppDelegate.firstTime, as after the first run.
            if wake { UserDefaults.standard.set("clone", forKey: "couchship.setup.next") }
            Task {
                await PhoneSteps.finish(store)
                if wake { return }
                route.phoneJoined = phone.isEmpty ? L("rail.phone") : phone
            }
        }
    }

    /// The rail always starts below the traffic lights; the trouble banner sits over the middle
    /// column and the right block, its edges in line with theirs (it used to
    /// run from the lights to 760 wide, in line with nothing, and pushed the rail down).
    @ViewBuilder private func frame(_ s: UIState) -> some View {
        DockedFrame(store: store, route: route) {
            parts(s)
        }
            .background(Color.csPage.ignoresSafeArea())
            .ignoresSafeArea()
            .foregroundStyle(Color.csText)
    }

    private func parts(_ s: UIState) -> some View {
        HStack(alignment: .top, spacing: 10) {
            Rail(store: store, route: route)
                .padding(.top, 32)
            VStack(spacing: 10) {
                if let b = Banner.top(s.banners, coreDown: store.link == .down) {
                    BannerRow(banner: b) { route.go("explain:" + b.kind) }
                        .frame(maxWidth: .infinity)
                }
                page(s)
            }
        }
        .padding(10)
    }

    @ViewBuilder private func page(_ s: UIState) -> some View {
        switch route.page {
        case "decide", "search", "task", "tasks", "today", "usage", "auto", "log", "phone", "settings", "new", "people":
            PageHost(store: store, route: route)
        default:
            if route.page.hasPrefix("explain:") {
                PageHost(store: store, route: route)
            } else {
                PageHost(store: store, route: route)
            }
        }
    }
}

/// Picks the page; pages register here.
struct PageHost: View {
    let store: StateStore
    let route: MainRoute
    @State private var settings = SettingsRoute()
    /// The usage page's range outlives the page (back on Usage, the range picked last).
    @State private var usage = UsageRoute()
    var body: some View {
        // Each page adds one line here (tasks, new, settings, usage, today / auto /
        // log, explain screens). A new page fades in a few points up.
        ZStack(alignment: .topLeading) {
            pages.id(Self.kind(route.page)).transition(Motion.page)
        }
        .animation(Motion.move, value: Self.kind(route.page))
        // A new task sent: its answer is followed on any page.
        .onChange(of: store.ui.results) { _, _ in NewTaskFollow.check(route, store.ui, store: store) }
    }

    /// Which page it is: a task picked in “Task”, search on Home is the same page.
    static func kind(_ page: String) -> String {
        switch page {
        case "task", "tasks", "bg": "tasks"
        case "settings", "phone", "new", "today", "auto", "log", "usage", "people": page
        case _ where page.hasPrefix(CloneSettingsPage.name): page
        default: "decide"
        }
    }

    @ViewBuilder private var pages: some View {
        switch route.page {
        case "settings":
            SettingsPage(store: store, route: route, sel: settings)
        case "phone":
            PhonePage(store: store, route: route)
        case "tasks", "task":
            // A new task just sent: shown opening until the computer started it.
            if route.page == "task", route.task == nil, let o = route.openingNew {
                OpeningTaskView(store: store, route: route, o: o)
            } else {
                TasksPage(store: store, route: route)
            }
        case "new":
            NewTaskPage(store: store, route: route)
        case "bg": BackgroundPage(store: store, route: route)
        case "today": TodayPage(store: store, route: route)
        case "auto": AutoPage(store: store, back: { route.go("settings") })
        case "people": PeoplePage(store: store, route: route)
        case "log": LogPage(store: store, route: route)
        case "usage":
            UsagePage(store: store, route: route, ur: usage)
        case let p where p.hasPrefix(CloneSettingsPage.name):
            CloneSettingsPage(store: store, route: route)
        default:
            HomePage(store: store, route: route)
        }
    }
}

/// The rail: 88 wide, white rounded block, icon over word, the badge on
/// Home (the cards waiting on you), dots on Today and Tasks, the orange + at the bottom.
///
/// The two dots light only for something new: Today for today's suggestions
/// not seen yet, Tasks for tasks newly “Stuck halfway” (done or published, not merged or checked);
/// opening that page counts as seen and puts its dot out. Both the same orange; hovering says how
/// many. What was seen is kept in this Mac's app settings, not in the core.
struct Rail: View {
    let store: StateStore
    let route: MainRoute
    /// “2026-11-30:3”: the day and how many of that day's suggestions were there when Today was opened.
    @AppStorage(RailNews.todayKey) private var seenToday = ""
    /// The “Stuck halfway” tasks seen on Tasks, one “{id}:{stage}” a line.
    @AppStorage(RailNews.halfwayKey) private var seenHalfway = ""

    struct Item: Identifiable {
        let id: String
        let key: String
        let symbol: String
    }
    /// Home: a small house, filled when it is the page.
    /// “Contact” under Home; “Auto-approve” moved into Settings › Suggestions and records.
    static let top = [Item(id: "decide", key: "rail.home", symbol: "house"),
                      Item(id: "people", key: "p.mac.rail", symbol: "person.2"),
                      Item(id: "today", key: "rail.today", symbol: "calendar"),
                      Item(id: "tasks", key: "rail.tasks", symbol: "list.bullet.rectangle")]
    static let bottom = [Item(id: "usage", key: "rail.usage", symbol: "chart.pie"),
                         Item(id: "log", key: "rail.log", symbol: "clock.arrow.circlepath"),
                         // Above Settings; an orange dot while no phone reaches it.
                         Item(id: "phone", key: "rail.phone", symbol: "iphone"),
                         Item(id: "settings", key: "rail.settings", symbol: "gearshape")]

    /// The rail's own parts; of the tasks only those “Stuck halfway” (its dot).
    private var railState: UIState {
        var s = store.view([.shell, .daily, .settings, .setup, .computer, .people])
        s.mini.tasks = store.halfwayTasks
        return s
    }

    var body: some View {
        let s = railState
        let news = RailNews(s, seenToday: seenToday, seenHalfway: seenHalfway)
        // No space between the items (after “Phone” was added): they are tall enough on their own, and all fit the lowest window.
        VStack(spacing: 0) {
            ForEach(Self.top) { i in
                switch i.id {
                case "decide": cell(i, badge: s.decideCount, dot: nil)
                case "people": cell(i, badge: People.badge(PeopleState(s.people)), dot: nil)
                case "today": cell(i, badge: 0, dot: news.today > 0 ? L("rail.newSuggestions %lld", news.today) : nil)
                default: cell(i, badge: 0, dot: news.halfway > 0 ? L("rail.newHalfway %lld", news.halfway) : nil)
                }
            }
            Rectangle().fill(Color.csLine).frame(width: 40, height: 1).padding(.vertical, 3)
            ForEach(Self.bottom) { i in
                if i.id == "phone" {
                    cell(i, badge: 0, dot: PhoneSteps.dot(PairingState(s.setup), relayUp: s.mini.computer.relay?.up ?? true, screen: s.screen) ? L("phone.dotHelp") : nil)
                } else {
                    cell(i, badge: 0, dot: nil)
                }
            }
            Spacer(minLength: 6)
            // Who works in terminals of their own has none here.
            if !Terminals.shared.theirs {
                let on = TerminalDock.shared.place != .hidden, n = Terminals.shared.count
                let tip = L(on ? "dock.hide" : "dock.show") + (n > 0 ? "  " + L("dock.nOpen %lld", n) : "")
                Button { DispatchQueue.main.async { TerminalDock.shared.toggle() } } label: {
                    // How many terminals are open: green, as what runs.
                    face("terminal", L("dock.terminal"), on: false, badge: n, color: .csGreen)
                        .foregroundStyle(on ? Color.csOrangeText : Color.csText)
                }
                .buttonStyle(.plain).help(tip).accessibilityLabel(L("dock.terminal") + (n > 0 ? " " + L("dock.nOpen %lld", n) : ""))
                .accessibilityIdentifier("rail.terminal")
                .padding(.bottom, 6)
            }
            Button { route.go("new") } label: {
                // Light: the one solid orange is on the card that is open.
                Image(systemName: "plus").font(.system(size: 17, weight: .semibold)).foregroundStyle(Color.csSoftText)
                    .frame(width: 48, height: 48).background(Circle().fill(Color.csSoft))
                    // On the new task page the ＋ is where you are: a ring round it.
                    .overlay(Circle().strokeBorder(Color.csOrangeText, lineWidth: 2).padding(-4).opacity(route.page == "new" ? 1 : 0))
            }
            .buttonStyle(.plain)
            .help(L("mini.newTaskHelp"))
            .accessibilityLabel(L("mini.newTask"))
            .keyboardShortcut("n", modifiers: .command)
        }
        // While uninstalling nothing else may be opened half way through.
        .disabled(Prefs(s.settings).uninstall["state"].string == "running")
        .padding(.horizontal, 4).padding(.top, 12).padding(.bottom, 14)
        .frame(width: 88)
        // As tall as the window gives, not as its items need: they go by it.
        .frame(minHeight: 0, maxHeight: .infinity)
        .background(GeometryReader { g in
            Color.clear.onAppear { tall = g.size.height }.onChange(of: g.size.height) { _, h in tall = h }
        })
        .cardBox(radius: 22)
        // On Today or Tasks what is there now counts as seen, including what comes in while there.
        .onAppear { markSeen(s) }
        .onChange(of: RailNews.watch(s, page: route.page)) { _, _ in markSeen(s) }
    }

    /// Each item's height: 58, less in a low window so that all nine and 「＋」 stay in it; the icons
    /// and the words keep their size (icon 24, text 13).
    @State private var tall: CGFloat = 700
    private var each: CGFloat { Self.each(tall) }
    /// 93 = padding 12 + 14, the line 1 + 3 + 3, the least space 6, under the terminal 6, 「＋」 48; nine items with the terminal.
    static func each(_ tall: CGFloat) -> CGFloat { min(58, max(46, ((tall - 93) / 9).rounded(.down))) }

    private func face(_ symbol: String, _ title: String, on: Bool, badge: Int, color: Color = .csYellow, dot: Bool = false) -> some View {
        VStack(spacing: 1) {
            // Nothing bold, picked or not: the light orange and the orange words say which.
            Image(systemName: symbol).font(.system(size: 24, weight: .regular))
                .frame(height: 28)
                .overlay(alignment: .topTrailing) {
                    if badge > 0 {
                        // On the icon's corner, longer numbers outwards: never over the icon.
                        Text(verbatim: badge > 99 ? "99+" : "\(badge)").font(.system(size: 12, weight: .bold))
                            .foregroundStyle(Color.csDarkText).padding(.horizontal, badge > 99 ? 3 : 5).frame(minWidth: 18, minHeight: 18)
                            .background(Capsule().fill(color)).fixedSize()
                            .frame(width: 0, height: 0, alignment: .leading).offset(x: -3, y: badge > 99 ? 1 : 3)
                    } else if dot {
                        Circle().fill(Color.csOrange).frame(width: 9, height: 9).offset(x: 7, y: -1)
                    }
                }
            Text(title).font(.system(size: 13)).lineLimit(1).minimumScaleFactor(0.75)
        }
        .frame(width: 80, height: each)
        .contentShape(Rectangle())
    }

    private func markSeen(_ s: UIState) {
        switch route.page {
        case "today": if let t = RailNews.todayMark(s) { seenToday = t }
        case "tasks", "task": seenHalfway = RailNews.halfwayKeys(s).joined(separator: "\n")
        default: break
        }
    }

    private func current(_ id: String) -> Bool {
        id == route.page || (id == "decide" && (route.page == "search" || route.page.hasPrefix("explain:")))
            || (id == "tasks" && route.page == "task")
            || (id == "settings" && (route.page.hasPrefix(CloneSettingsPage.name) || route.page == "auto"))
    }

    /// `dot`: what the dot means when it is lit (the hover text), nil when it is out.
    private func cell(_ i: Item, badge: Int, dot: String?) -> some View {
        let on = current(i.id)
        // “Home” also goes back to the latest thing to decide.
        return Button { route.go(i.id); if i.id == "decide" { route.land() } } label: {
            face(on && ["decide", "people"].contains(i.id) ? i.symbol + ".fill" : i.symbol, L(i.key), on: on, badge: badge, dot: dot != nil)
            .foregroundStyle(on ? Color.csOrangeText : Color.csText)
            .background(RoundedRectangle(cornerRadius: 14, style: .continuous).fill(on ? Color.csSelected : .clear))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .help(dot ?? "")
        .accessibilityLabel(L(i.key) + (badge > 0 ? " " + L("mini.nCards %lld", badge) : "") + (dot.map { ", " + $0 } ?? ""))
    }
}

/// What is new for the rail's two dots, from the state and what this Mac remembers seeing.
struct RailNews {
    static let todayKey = "couchship.seen.today"
    static let halfwayKey = "couchship.seen.halfway"
    /// Today's suggestions not seen yet.
    let today: Int
    /// Tasks newly “Stuck halfway”.
    let halfway: Int

    init(_ s: UIState, seenToday: String, seenHalfway: String) {
        let pending = s.mini.daily?.pending ?? 0
        let parts = seenToday.split(separator: ":")
        if parts.count == 2, String(parts[0]) == Self.day(), let n = Int(parts[1]) {
            today = max(0, pending - n)
        } else {
            today = pending
        }
        let seen = Set(seenHalfway.split(separator: "\n").map(String.init))
        halfway = Self.halfwayKeys(s).filter { !seen.contains($0) }.count
    }

    /// Done, and one step of the person's missing (`Halfway`).
    static func halfwayKeys(_ s: UIState) -> [String] {
        s.mini.tasks.filter(TasksModel.isHalfway).map { $0.id + ":" + $0.stage }
    }

    /// 「2026-11-30:3」 for today's batch, nil before there is one (nothing to have seen yet).
    static func todayMark(_ s: UIState) -> String? {
        s.mini.daily.map { day() + ":" + String($0.pending) }
    }

    /// Changes whenever being on a page should mark more as seen.
    static func watch(_ s: UIState, page: String) -> String {
        page + "|" + (todayMark(s) ?? "") + "|" + halfwayKeys(s).joined(separator: ",")
    }

    static func day(_ d: Date = Date()) -> String {
        let c = Calendar.current.dateComponents([.year, .month, .day], from: d)
        return String(format: "%04d-%02d-%02d", c.year ?? 0, c.month ?? 0, c.day ?? 0)
    }
}

/// The mini window's status card: the reach line with “Connect”
/// on the right, today's cost at API prices in big type with the tokens under it, a hairline, then the two limits as
/// bars, one over the other. The main window says the same in one line (`UsageLine`). Something
/// wrong (the background not running, the account disabled, the plugin broken) shows in the top line instead of a green
/// “Your phone can reach this computer”.
struct StatusCardBody: View {
    let noPhone: Bool
    let up: Bool
    let todayTokens: Int
    let todayUsd: Double?
    let quota: Quotas?
    var trouble: StatusTrouble? = nil
    var connect: () -> Void = {}

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            StatusTop(noPhone: noPhone, up: up, trouble: trouble, connect: connect)
            TodayUsage(tokens: todayTokens, usd: todayUsd)
            Rectangle().fill(Color.csLine).frame(height: 1)
            QuotaRow(quota: quota)
        }
        .padding(.horizontal, 16).padding(.top, 13).padding(.bottom, 15)
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

/// The top line of the status card: whether the phone can reach this computer, or, used without a
/// phone, grey “No phone yet” alone (no second line)
/// and a light orange “Connect” on the right. A long
/// reach line wraps between words beside the button, never a letter a line (2026-11-23 the old
/// one-line version squeezed 「No phone connected yet」 so; StatusTopTests checks every language).
struct StatusTop: View {
    let reach: String
    let dot: StatusDot
    /// The “Connect” button's title; nil when a phone is connected (no button).
    var connectTitle: String? = nil
    /// A small grey line under the reach line: what connecting a phone is for.
    var sub: String? = nil
    var connect: () -> Void = {}

    /// Something wrong comes first, then no phone, then whether the server is reachable.
    init(noPhone: Bool, up: Bool, trouble: StatusTrouble? = nil, connect: @escaping () -> Void) {
        if let trouble {
            self.init(reach: trouble.text, dot: trouble.dot)
        } else {
            self.init(reach: noPhone ? L("phone.none") : (up ? L("mini.phoneOk") : L("mini.serverDown")),
                      dot: !noPhone && up ? .green : .gray,
                      connectTitle: noPhone ? L("phone.connect") : nil, connect: connect)
        }
    }

    init(reach: String, dot: StatusDot, connectTitle: String? = nil, sub: String? = nil, connect: @escaping () -> Void = {}) {
        self.reach = reach
        self.dot = dot
        self.connectTitle = connectTitle
        self.sub = sub
        self.connect = connect
    }

    var body: some View {
        HStack(spacing: 8) {
            Dot(c: dot)
            VStack(alignment: .leading, spacing: 1) {
                Text(reach).font(.system(size: 13, weight: .semibold))
                    .foregroundStyle(dot == .red ? Color.csRedText : Color.csSecondary)
                    .fixedSize(horizontal: false, vertical: true)
                if let sub {
                    Text(sub).font(.system(size: 12)).foregroundStyle(Color.csSecondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            .layoutPriority(1)
            Spacer(minLength: 8)
            if let connectTitle {
                Button(connectTitle, action: connect)
                    .buttonStyle(PillStyle(kind: .soft, height: 28, font: 12, hPad: 12)).fixedSize()
            }
        }
        .frame(minHeight: 26)
    }
}

/// Today's use on this computer (“This computer's usage today”): the cost at API prices in big type,
/// “Today’s API-equivalent cost  Usage 1.33B” under it; the same number as Usage's
/// “today”. Not priced: the tokens in big type, “Used today” under them.
struct TodayUsage: View {
    let tokens: Int
    let usd: Double?
    @Environment(\.miniType) private var mini
    var body: some View {
        VStack(alignment: .leading, spacing: 1) {
            Text(usd.map(UsageModel.money) ?? Fmt.tokens(tokens))
                .font(.system(size: mini ? 18 : 22, weight: .bold)).tracking(-0.4).fixedSize()
                // The numbers roll to the new amount.
                .contentTransition(.numericText())
                .animation(Motion.move, value: usd.map(UsageModel.money) ?? Fmt.tokens(tokens))
            Text(usd == nil ? L("mini.todayNoUsd") : Fmt.flat(L("mini.todayUsd %@", Fmt.tokens(tokens))))
                .font(.system(size: 12)).foregroundStyle(Color.csSecondary)
                .fixedSize(horizontal: false, vertical: true)
        }
        .combinedA11y()
    }
}

/// Something wrong that the status card's top line says instead of “Your phone can reach this computer” (the card kept a green dot while the banner said the background was not running, the
/// account was disabled or the plugin was broken). The same state the banner reads.
struct StatusTrouble: Equatable {
    let text: String
    let dot: StatusDot

    static func of(_ banners: [Banner], coreDown: Bool) -> StatusTrouble? {
        if coreDown { return StatusTrouble(text: L("status.coreDown"), dot: .red) }
        let kinds = Set(banners.map(\.kind))
        if kinds.contains("account_disabled") { return StatusTrouble(text: L("status.disabled"), dot: .red) }
        if kinds.contains("plugin_broken") { return StatusTrouble(text: L("status.plugin"), dot: .yellow) }
        if kinds.contains("no_claude") { return StatusTrouble(text: L("status.noClaude"), dot: .yellow) }
        return nil
    }
}

/// How this Mac stands, in one line on the page itself above everything (the phone's
/// `UsageBar`): a dot, green while the phone reaches it, today's cost at API prices, the two limits as thin bars with
/// how much is used, yellow when nearly used up, when it is back in red once used up. With the pointer on it, when each
/// starts again; a click opens Usage.
struct UsageLine: View {
    let computer: Computer
    var noPhone = false
    /// The clone's card right under this says “Connect” already: not twice, one above the other.
    var saidBelow = false
    var trouble: StatusTrouble? = nil
    var connect: () -> Void = {}
    let open: () -> Void
    @State private var over = Arg.has("-CouchShipUsageOver")   // screenshots

    /// A glance; the exact amount is on Usage.
    static func money(_ c: Computer) -> String { c.todayUsd.map { UsageModel.glance($0) } ?? Fmt.tokens(c.todayTokens ?? 0) }

    private var dot: StatusDot { trouble?.dot ?? (!noPhone && computer.relay?.up ?? true ? .green : .gray) }
    private var reach: String { trouble?.text ?? (noPhone ? L("phone.none") : computer.relay?.up ?? true ? L("mini.phoneOk") : L("mini.serverDown")) }
    private var items: [(name: String, long: String, q: Quota?)] {
        let q = computer.quotaNow
        return [(L("home.q5"), L("quota.h5"), q?.h5), (L("home.q7"), L("quota.d7"), q?.d7)]
    }
    private var tip: String {
        ([reach, computer.todayUsd == nil ? L("mini.todayNoUsd") : Fmt.flat(L("mini.todayUsd %@", Fmt.tokens(computer.todayTokens ?? 0)))]
            + items.compactMap { x in x.q.map { x.long + "  " + L("quota.used %lld", Ring.used($0.pct)) + (Fmt.reset($0.resetAt).map { "  " + $0 } ?? "") } }).joined(separator: "\n")
    }

    var body: some View {
        VStack(spacing: 6) {
            Button(action: open) {
                HStack(spacing: 16) {
                    HStack(spacing: 7) {
                        Dot(c: dot)
                        Text(Self.money(computer)).font(.system(size: 17, weight: .bold, design: .rounded)).monospacedDigit().fixedSize()
                            .contentTransition(.numericText()).animation(Motion.move, value: Self.money(computer))
                    }
                    if computer.quota?.h5 == nil && computer.quota?.d7 == nil {
                        Text(L("quota.none")).font(.system(size: 13)).foregroundStyle(Color.csSecondary).lineLimit(1).frame(maxWidth: .infinity, alignment: .trailing)
                    } else {
                        // Never wider than the column: the last one makes its words a little smaller instead.
                        ViewThatFits(in: .horizontal) { meters(bar: true); meters(bar: false); meters(bar: false, tight: true) }
                    }
                }
                .padding(.horizontal, 10).frame(height: 30)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .onHover { over = $0 }
            .help(tip)
            .accessibilityLabel(tip.replacingOccurrences(of: "\n", with: ", ")).accessibilityHint(L("mini.statusHint"))
            if noPhone, !saidBelow, trouble == nil {
                HStack(spacing: 8) {
                    Text(L("phone.none")).font(.system(size: 13)).foregroundStyle(Color.csSecondary).fixedSize(horizontal: false, vertical: true)
                    Spacer(minLength: 8)
                    Button(L("phone.connect"), action: connect).buttonStyle(PillStyle(kind: .soft, height: 28, font: 12, hPad: 12)).fixedSize()
                }
                .padding(.horizontal, 10)
            }
        }
    }

    private func meters(bar: Bool, tight: Bool = false) -> some View {
        HStack(spacing: tight ? 10 : 16) { ForEach(items, id: \.name) { x in meter(x.name, x.q, bar: bar, tight: tight) } }
    }

    @ViewBuilder private func meter(_ name: String, _ q: Quota?, bar: Bool, tight: Bool) -> some View {
        let level = q.map { Ring.level(pct: $0.pct) }
        HStack(spacing: tight ? 5 : 7) {
            Text(name).font(.system(size: 12)).foregroundStyle(Color.csSecondary).fixedSize()
            if let q, level == .out {
                Text(q.resetAt.map { L("quota.backAt %@", Fmt.time.string(from: $0)) } ?? L("quota.out")).foregroundStyle(Color.csRedText)
                    .minimumScaleFactor(0.85).fixedSize(horizontal: !tight, vertical: true)
                if bar { Spacer(minLength: 0) }
            } else {
                if bar { QuotaBar(pct: q?.pct, least: 18) }
                Text(over ? Fmt.reset(q?.resetAt) ?? "—" : q.map { Fmt.percent(Ring.used($0.pct)) } ?? "—")
                    .foregroundStyle(level == .high ? Color.csRedText : level == .low ? Color.csOrangeText : Color.csText)
                    .minimumScaleFactor(0.85).fixedSize(horizontal: !tight, vertical: true).contentTransition(.opacity)
            }
        }
        .font(.system(size: 12.5, weight: .semibold)).monospacedDigit().lineLimit(1)
        .frame(maxWidth: bar ? .infinity : nil)
    }
}

/// The search field on top of the middle column.
struct SearchField: View {
    @Binding var text: String
    var focus: FocusState<Bool>.Binding
    var body: some View {
        HStack(spacing: 8) {
            Image(systemName: "magnifyingglass").foregroundStyle(Color.csSecondary)
            TextField(L("search.placeholder"), text: $text)
                .textFieldStyle(.plain).font(.system(size: 15))
                .focused(focus)
                .onKeyPress(.escape) { text = ""; focus.wrappedValue = false; return .handled }
            if text.isEmpty {
                Text(verbatim: "⌘F").font(.system(size: 12, weight: .semibold)).foregroundStyle(Color.csSecondary)
                    .padding(.horizontal, 6).padding(.vertical, 2).background(RoundedRectangle(cornerRadius: 6).fill(Color.csChip))
            } else {
                Button { text = ""; focus.wrappedValue = false } label: { Image(systemName: "xmark.circle.fill").foregroundStyle(Color.csFaint) }
                    .buttonStyle(.plain).accessibilityLabel(L("search.clear"))
            }
        }
        .padding(.horizontal, 16)
        .frame(height: 44)
        .background(Capsule().fill(Color.csCard))
        // Drawn inside the edge, so the column doesn't cut it off left and right.
        .overlay(Capsule(style: .circular).strokeBorder(text.isEmpty && !focus.wrappedValue ? Color.clear : Color.csOrange, lineWidth: 1.5))
    }
}

/// Search results: the cards of “Task”, the words found marked.
struct SearchResults: View {
    let query: String
    let results: [TaskItem]
    let cards: [Card]
    let pick: (TaskItem) -> Void
    var body: some View {
        let waits = TasksModel.waits(cards.filter(\.isOpen))
        VStack(alignment: .leading, spacing: 8) {
            if results.isEmpty {
                VStack(spacing: 10) {
                    Text(L("search.none %@", query)).font(.system(size: 15, weight: .bold))
                    Text(L("search.noneHint")).font(.system(size: 13)).foregroundStyle(Color.csSecondary).multilineTextAlignment(.center)
                        .fixedSize(horizontal: false, vertical: true)
                }
                .padding(24).frame(maxWidth: .infinity).cardBox()
            } else {
                HStack(alignment: .firstTextBaseline) {
                    Text(L("search.found %lld", results.count)).font(.system(size: 17, weight: .bold))
                    Spacer()
                    Text(Fmt.flat(L("search.scope"))).font(.system(size: 12)).foregroundStyle(Color.csSecondary)
                }
                .padding(.horizontal, 8)
                ForEach(results) { t in
                    let state = TaskState(t, card: waits[t.id])
                    ListRow(project: t.project, time: Fmt.corner(t.startedAt), dot: state.dot, pinned: t.pinned, title: t.title, hit: Self.hit(t, query), line: state.line,
                            dial: state.works ? Dial(at: state.at, quiet: state.quiet) : nil, mark: query, from: t)
                        .clickCard { pick(t) }
                }
            }
        }
    }
}

extension SearchResults {
    /// Where the words were found when it is not the task's name or project: what you first said to
    /// it, or the name of its version (“pair” found “Scan to pair” with nothing showing why).
    static func hit(_ t: TaskItem, _ query: String) -> String? {
        let q = query.trimmingCharacters(in: .whitespaces)
        guard !q.isEmpty, !t.title.localizedCaseInsensitiveContains(q), !t.project.localizedCaseInsensitiveContains(q) else { return nil }
        if let a = t.asked, a.localizedCaseInsensitiveContains(q) { return L("search.hitAsked %@", a) }
        if let b = t.branch, b.localizedCaseInsensitiveContains(q) { return L("search.hitBranch %@", b) }
        return nil
    }
}

/// The match marked with a light orange background.
struct Highlighted: View {
    let text: String
    let query: String
    var body: some View {
        Text(attributed)
    }
    var attributed: AttributedString {
        var a = AttributedString(text)
        let q = query.trimmingCharacters(in: .whitespaces)
        if !q.isEmpty, let r = text.range(of: q, options: .caseInsensitive), let ar = Range(r, in: a) {
            a[ar].backgroundColor = Color.csSelected
        }
        return a
    }
}
