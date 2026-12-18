// Usage: the
// middle column picks today / 7 days / 30 days and shows the limits, the 20% alert switch and
// "how the price is worked out"; the right shows the range picked (bars, top tasks, by model,
// by project, where the money went), all tasks, one task, or the price explanation. The numbers
// are the core's, the same `usage` the phones get; the page asks with `requestUsage` and the core
// keeps it fresh while it is open.

import SwiftUI

@MainActor
@Observable
final class UsageRoute {
    enum Right: Equatable { case range, all, task(String, fromAll: Bool), how }
    var range = Arg.value("-CouchShipUsageRange") ?? "week"
    var right: Right = {
        if Arg.has("-CouchShipUsageHow") { return .how }
        if Arg.has("-CouchShipUsageAll") { return .all }
        if let t = Arg.value("-CouchShipUsageTask") { return .task(t, fromAll: false) }
        return .range
    }()
    /// The last numbers the core sent, shown while the page waits for new ones, so coming back
    /// never flashes "No usage yet" and $0.00.
    var last: UsagePageData?
}

struct UsagePage: View {
    let store: StateStore
    let route: MainRoute
    /// Kept by the page host, so the range picked last is there again.
    let ur: UsageRoute
    @State private var query = ""
    @FocusState private var searching: Bool

    var body: some View {
        let s = store.ui
        let fresh = UsagePageData(s.main)
        let data = fresh?.loaded == true ? fresh : (ur.last ?? fresh)
        Group {
                // One page from top to bottom: a task, all of them and how it is worked out open over it.
                let bar = self.bar(data)
                LeftDetail(open: ur.right != .range, title: bar.title, small: bar.small, card: false, back: { ur.right == .how ? (ur.right = .range) : back() }) {
                    middle(s, data)
                } detail: {
                    right(data)
                }
        }
        .onChange(of: route.usageOf, initial: true) { _, t in
            if let t { ur.right = .task(t, fromAll: false); route.usageTaken() }
        }
        .task(id: ask) { request() }
        // The core's page lost its numbers (opened again from the mini window, a core restart):
        // ask again, or the page stays at "No usage yet".
        .onChange(of: fresh?.loaded ?? false) { _, loaded in if !loaded { request() } }
        .onChange(of: fresh, initial: true) { _, f in if let f, f.loaded { ur.last = f } }
        // The search field takes focus only on Cmd-F, not on opening (as on "Waiting for you").
        .onAppear { DispatchQueue.main.async { searching = false } }
        .background {
            Button("") { searching = true }.keyboardShortcut("f", modifiers: .command).hidden()
            Button("") { back() }.keyboardShortcut("[", modifiers: .command).hidden()
        }
    }

    /// What the right side asks the core for.
    private var ask: String {
        switch ur.right {
        case .task(let t, _): "task:" + t
        default: range
        }
    }

    /// Days recorded so far (install day through today). Until the first report it counts as full.
    private var recorded: Int {
        let f = UsagePageData(store.ui.main)
        return UsageText.recorded((f?.loaded == true ? f : (ur.last ?? f))?.report.sinceInstall)
    }
    /// The range shown: the one picked last, or the nearest one still listed when that row is left
    /// out because it would repeat another. `ur.range` keeps the pick.
    private var range: String { UsageText.visible(ur.range, recorded: recorded) }

    private func request() {
        var a: [String: Any] = ["type": "requestUsage", "range": range]
        if case .task(let t, _) = ur.right { a["task_id"] = t; a["range"] = "week" }
        store.act(a)
    }

    private func back() {
        switch ur.right {
        case .task(_, fromAll: true): ur.right = .all
        case .task where route.leaveUsage(): ur.right = .range
        case .task, .all: ur.right = .range
        default: break
        }
    }

    /// One task's numbers with Claude Code's own total, the same as on its row and in its message box; what the requests do not add up to is "Other", as for a whole stretch.
    private func whole(_ r: UsageReport, _ task: String) -> UsageReport {
        guard let usd = store.ui.mini.tasks.first(where: { $0.id == task })?.usageUsd, usd > (r.total.usd ?? 0) else { return r }
        var r = r
        r.officialUsd = usd
        return r
    }

    /// The name of what is open over the page, and the small line under it.
    private func bar(_ d: UsagePageData?) -> (title: String, small: String?) {
        switch ur.right {
        case .how: return (L("usage.how"), nil)
        case .task(let id, _):
            let t = d?.taskId == id ? d?.report.byTask.first : nil, known = store.ui.mini.tasks.first { $0.id == id }
            return (t?.name ?? known?.title ?? "", ItemHeadText.projectLine(t?.project ?? known?.project, title: t?.name ?? known?.title ?? ""))
        default:
            guard let r = d?.report else { return (UsageText.tasksTitle(range, recorded: recorded), nil) }
            return (UsageText.tasksTitle(range, recorded: recorded, from: UsageText.from(r)), L("usage.tasksSum %@", UsageModel.money(r.headlineUsd ?? r.taskSum)))
        }
    }

    // ------------------------------------------------------------------ middle

    @ViewBuilder private func middle(_ s: UIState, _ d: UsagePageData?) -> some View {
        VStack(spacing: 10) {
            SearchField(text: $query, focus: $searching)
            ScrollView {
                if !query.trimmingCharacters(in: .whitespaces).isEmpty {
                    SearchResults(query: query, results: Search.find(query, in: s), cards: s.mini.cards) { t in
                        query = ""
                        route.go("task", task: t.id)
                    }
                } else {
                    VStack(alignment: .leading, spacing: 10) {
                        Text(L("usage.title")).font(.system(size: 20, weight: .bold)).padding(.horizontal, 6).padding(.top, 8)
                        quotaCard(d?.report.quota ?? UsageQuota(), computer: s.mini.computer, s)
                        onePage(d)
                        Button { ur.right = .how } label: {
                            HStack {
                                Text(L("usage.how")).font(.system(size: 15, weight: .semibold))
                                Spacer(minLength: 8)
                                RowChevron()
                            }
                            .padding(.horizontal, 16).frame(minHeight: 50).contentShape(Rectangle())
                        }
                        .buttonStyle(.plain).cardBox().hoverable()
                        Text(UsageText.footer(d?.report)).font(.system(size: 12)).foregroundStyle(Color.csSecondary)
                            .padding(.horizontal, 6).fixedSize(horizontal: false, vertical: true)
                    }
                    .padding(.bottom, 10)
                }
            }
        }
    }

    /// The stretches side by side, the one picked in full under them.
    @ViewBuilder private func onePage(_ d: UsagePageData?) -> some View {
        let n = UsageText.recorded(d?.report.sinceInstall)
        HStack(spacing: 6) {
            ForEach(UsageText.ranges.filter { UsageText.shows($0, recorded: n) }, id: \.self) { r in
                let on = range == r
                Button { ur.range = r; ur.right = .range } label: {
                    Text(UsageText.tabName(r, recorded: n, readBefore: d?.report.readBefore == true)).font(.system(size: 13, weight: on ? .bold : .semibold))
                        .lineLimit(1).minimumScaleFactor(0.8)
                        .frame(maxWidth: .infinity).frame(height: 32)
                        .foregroundStyle(on ? Color.csOrangeText : Color.csSecondary)
                        .background(Capsule().fill(on ? Color.csSelected : Color.csChip)).contentShape(Capsule())
                }
                .buttonStyle(.plain).accessibilityAddTraits(on ? .isSelected : [])
            }
        }
        .padding(.top, 4)
        if let d, d.loaded, !d.report.hasData {
            EmptyUsage()
        } else if let d, d.loaded {
            // The numbers of the stretch before stay, faded, till the new ones come.
            RangeView(report: d.report, range: d.range ?? range) { ur.right = .task($0, fromAll: false) } all: { ur.right = .all }
                .opacity(d.taskId == nil && d.range == range ? 1 : 0.45)
        } else {
            Color.clear.frame(height: 200).cardBox()
        }
    }

    /// "Claude limits" (the same words as the status card) with the 80% reminder switch at its
    /// foot (the switch belongs to the limits, not after the periods).
    private func quotaCard(_ q: UsageQuota, computer: Computer, _ s: UIState) -> some View {
        // The limits as the usage report has them, else as the status card does (the same source).
        // Past its reset time with nothing newer: from 0 (`Quota.at`).
        let now = Date()
        let one = { (x: UsageQuota.One?, c: Quota?) -> UsageQuota.One? in
            guard let q = (x.map { Quota(pct: $0.pct, resetAt: $0.resetAt) } ?? c)?.at(now) else { return nil }
            return .init(pct: q.pct, resetAt: q.resetAt)
        }
        let h5 = one(q.h5, computer.quota?.h5), d7 = one(q.d7, computer.quota?.d7)
        // The other kinds Claude Code reports, one row each under the two, the same look; none reported, none shown. Only other kinds (a gateway's spend limit alone): the two empty rows are left out.
        let more = QuotaMore.rows(computer.quota?.more, now: now)
        let pair = h5 != nil || d7 != nil
        return VStack(alignment: .leading, spacing: 12) {
            Text(L("usage.quotaCard")).font(.system(size: 14, weight: .bold))
            if !pair && more.isEmpty {
                Text(L("usage.noData")).font(.system(size: 13)).foregroundStyle(Color.csSecondary)
            } else {
                if pair {
                    limit(L("quota.h5"), h5)
                    Rectangle().fill(Color.csLine).frame(height: 1)
                    limit(L("quota.d7"), d7)
                }
                ForEach(more) { m in
                    if pair || m.id != more.first?.id { Rectangle().fill(Color.csLine).frame(height: 1) }
                    limit(m.name, UsageQuota.One(pct: m.pct, resetAt: m.resetAt))
                }
            }
            Rectangle().fill(Color.csLine).frame(height: 1)
            alertRow(s)
        }
        .padding(16).frame(maxWidth: .infinity, alignment: .leading).cardBox()
    }

    /// One limit, as on the phone (bars, not rings): its name and when it starts again, how much is used,
    /// and the bar; nearly used up and used up in words too.
    private func limit(_ name: String, _ q: UsageQuota.One?) -> some View {
        let level = q.map { Ring.level(pct: $0.pct) }
        let reset = level == .out ? q?.resetAt.map { L("quota.backAt %@", Fmt.time.string(from: $0)) } : Fmt.reset(q?.resetAt)
        return VStack(alignment: .leading, spacing: 8) {
            HStack(alignment: .firstTextBaseline, spacing: 12) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(name).font(.system(size: 14, weight: .semibold))
                    HStack(spacing: 8) {
                        if let reset { Text(reset) }
                    }
                    .font(.system(size: 12)).foregroundStyle(Color.csSecondary)
                }
                Spacer(minLength: 0)
                Text(level == .out ? L("quota.out") : q.map { L("quota.used %lld", Ring.used($0.pct)) } ?? "—")
                    .font(.system(size: 14, weight: .semibold)).monospacedDigit()
                    .foregroundStyle(level == .out || level == .high ? Color.csRedText : level == .low ? Color.csOrangeText : .csText).fixedSize()
            }
            QuotaBar(pct: q?.pct)
        }
        .combinedA11y()
    }

    private func alertRow(_ s: UIState) -> some View {
        HStack(spacing: 12) {
            VStack(alignment: .leading, spacing: 2) {
                Text(L("usage.alert")).font(.system(size: 14, weight: .semibold)).fixedSize(horizontal: false, vertical: true)
                Text(L("usage.alertSmall")).font(.system(size: 12)).foregroundStyle(Color.csSecondary).fixedSize(horizontal: false, vertical: true)
            }
            Spacer()
            Toggle("", isOn: Binding(get: { s.settings["quota_alert"].bool ?? true },
                                     set: { store.act(["type": "setQuotaAlert", "on": $0]) }))
                .toggleStyle(.switch).labelsHidden().tint(Color.csGreen)
                .accessibilityLabel(L("usage.alert"))
        }
    }

    // ------------------------------------------------------------------ right

    @ViewBuilder private func right(_ d: UsagePageData?) -> some View {
        if ur.right == .how {
            HowView(report: d?.report)
        } else if let d, !d.loaded {
            // Asked, not here yet: nothing, rather than "No usage yet" (it is not known yet).
            Color.clear
        } else if let d, !d.report.hasData {
            EmptyUsage()
        } else if let d {
            switch ur.right {
            case .all: AllTasks(report: d.report, range: range) { ur.right = .task($0, fromAll: true) }
            case .task(let t, let fromAll):
                if d.taskId == t {
                    TaskUsage(report: whole(d.report, t), open: { route.go("task", task: t) })
                } else { Color.clear }
            default: Color.clear
            }
        } else {
            Color.clear
        }
    }
}

// ------------------------------------------------------------------ text

enum UsageText {
    /// Days recorded: install day through today, counting both. Unknown install (old report) = full.
    static func recorded(_ since: Date?, now: Date = .now) -> Int {
        guard let since else { return .max }
        let cal = Calendar.current
        let n = cal.dateComponents([.day], from: cal.startOfDay(for: since), to: cal.startOfDay(for: now)).day ?? 0
        return max(1, n + 1)
    }
    /// The stretches, shortest first: today, 7 days, 2 weeks, 30 days, since the install
    /// (the phone's `usagePeriods`).
    static let ranges = ["day", "week", "fortnight", "month", "all"]
    /// A stretch is listed only when it covers more than the one before: "Last 7 days" from the 2nd day
    /// ("Last {N} days" till the 7th); "2 weeks" and "30 days" once that
    /// full; "Since install" when longer than every stretch listed before it (unknown install: never).
    static func shows(_ r: String, recorded n: Int) -> Bool {
        switch r {
        case "week": n > 1
        case "fortnight": n >= 14
        case "month": n >= 30
        case "all": n != .max && n > (n >= 30 ? 30 : n >= 14 ? 14 : 7)
        default: true
        }
    }
    /// The nearest listed stretch at or below `r`.
    static func visible(_ r: String, recorded n: Int) -> String {
        let i = ranges.firstIndex(of: r) ?? 1
        return ranges[...i].last { shows($0, recorded: n) } ?? "day"
    }
    /// "Last 7 days" once 7 days are recorded, before that "Last {N} days"; "2 weeks", "30 days", "Since install".
    /// The tab's word: no date there, too narrow (the date is the card's first line).
    /// With the usage from before the install read, the last tab is "All", not "Since install"
    /// ("Since {date}" did not fit at 540 points).
    static func tabName(_ r: String, recorded n: Int, readBefore: Bool) -> String {
        r == "all" && readBefore ? L("usage.allShort") : rangeName(r, recorded: n)
    }
    /// `from`: the first day counted when it is before the install ("Since {date}").
    static func rangeName(_ r: String, recorded n: Int = .max, from: Date? = nil) -> String {
        switch r {
        case "day": L("usage.today")
        case "fortnight": L("usage.fortnight")
        case "month": n < 30 ? L("usage.lastN %lld", n) : L("usage.month")
        case "all": from.map { L("usage.sinceFromShort %@", Fmt.date.string(from: $0)) } ?? L("usage.sinceInstallShort")
        default: n < 7 ? L("usage.lastN %lld", n) : L("usage.week")
        }
    }
    static func tasksTitle(_ r: String, recorded n: Int = .max, from: Date? = nil) -> String {
        switch r {
        case "day": L("usage.tasksDay")
        case "fortnight": L("usage.tasksFortnight")
        case "month": n < 30 ? L("usage.tasksN %lld", n) : L("usage.tasksMonth")
        case "all": from.map { L("usage.tasksFrom %@", Fmt.date.string(from: $0)) } ?? L("usage.tasksAll")
        default: n < 7 ? L("usage.tasksN %lld", n) : L("usage.tasksWeek")
        }
    }
    /// Dates as everywhere else in the app (`Fmt.date`), by its language, not the Mac's region.
    private static func format(_ key: String) -> DateFormatter {
        let f = DateFormatter()
        f.dateFormat = L(key)
        return f
    }
    nonisolated(unsafe) static let mdw = format("day.formatWeek")
    /// Under the thin bars: "11/28", in French and Spanish "28/11" (the phone's `shortDay`).
    nonisolated(unsafe) static let slash = format("day.formatSlash")
    /// The days from the install day on (a range drawn as many days as it is called).
    static func sinceInstall(_ days: [UsageDay], _ since: Date?) -> [UsageDay] {
        guard let since else { return days }
        let kept = days.filter { ($0.date ?? .distantFuture) >= since }
        return kept.isEmpty ? days : kept
    }
    /// The price list's "2026-11-12" as "Nov 12" (one way of writing dates on the page).
    static func version(_ v: String?) -> String {
        guard let v else { return "—" }
        return UsageModel.day(v).map { Fmt.date.string(from: $0) } ?? v
    }
    /// "6" (an hour mark), in English as the Mac writes it, "6 AM".
    static func hour(_ h: Int) -> String {
        guard Fmt.numLocale.language.languageCode?.identifier == "en", let d = Calendar.current.date(bySettingHour: h, minute: 0, second: 0, of: .now),
              Fmt.time.dateFormat.contains("a") else { return L("usage.hour %lld", h) }
        return d.formatted(Date.FormatStyle().hour(.defaultDigits(amPM: .abbreviated)).locale(Locale(identifier: "en_US")))
    }
    static func footer(_ r: UsageReport?) -> String {
        if let r, r.readBefore, let from = r.sinceInstall, let at = r.installDay {
            return L("usage.footerFrom %@ %@", Fmt.date.string(from: from), Fmt.date.string(from: at))
        }
        return L("usage.footer %@", r?.installDay.map { Fmt.date.string(from: $0) } ?? "—")
    }
    /// The first day counted, when it is before the install.
    static func from(_ r: UsageReport?) -> Date? { r?.readBefore == true ? r?.sinceInstall : nil }
    static func subtitle(_ r: String, report: UsageReport, now: Date = .now) -> String {
        switch r {
        case "day": return Fmt.flat(L("usage.subDay %@ %@", mdw.string(from: now), TimeText.time(now)))
        default:
            // From the range's first day, or the install day when that is later (the days before have no data).
            let first = report.days.first?.date
            let from = [first, report.sinceInstall].compactMap { $0 }.max()
            return L("usage.subRange %@", from.map { Fmt.date.string(from: $0) } ?? "—")
        }
    }
}

private enum KindColor {
    static let order = ["cw", "out", "cr", "in"]
    static func color(_ k: String) -> Color {
        switch k {
        case "cw": Color(red: 0.71, green: 0.33, blue: 0.05)
        case "out": .csOrange
        case "cr": Color(red: 0.97, green: 0.78, blue: 0.60)
        default: Color(red: 0.54, green: 0.52, blue: 0.49)
        }
    }
    static func name(_ k: String) -> String { L("usage.kind_" + k) }
}

// ------------------------------------------------------------------ pieces

/// One white card of the page: its name ("Prices · USD per million units of usage": what comes after the dot small at the right), then
/// what it says.
private struct Section<Content: View>: View {
    var title = ""
    var note: String? = nil
    @ViewBuilder let content: () -> Content
    var body: some View {
        let words = title.components(separatedBy: " · ")
        VStack(alignment: .leading, spacing: 0) {
            if !title.isEmpty {
                HStack(alignment: .firstTextBaseline, spacing: 12) {
                    Text(words[0]).font(.system(size: 15, weight: .bold)).fixedSize(horizontal: false, vertical: true).accessibilityAddTraits(.isHeader)
                    Spacer(minLength: 0)
                    if let n = note ?? (words.count > 1 ? words[1] : nil) {
                        Text(n).font(.system(size: 12)).foregroundStyle(Color.csSecondary).multilineTextAlignment(.trailing).fixedSize(horizontal: false, vertical: true)
                    }
                }
                .padding(.horizontal, 16).padding(.top, 14).padding(.bottom, 4)
            }
            content()
        }
        .frame(maxWidth: .infinity, alignment: .leading).cardBox()
    }
}

/// The one total of a card: the money, how much was used and how often under it.
private struct Total: View {
    let usd: String
    let sub: String
    var body: some View {
        VStack(alignment: .leading, spacing: 1) {
            Text(usd).font(.system(size: 28, weight: .bold, design: .rounded)).monospacedDigit().lineLimit(1).minimumScaleFactor(0.6)
            Text(sub).font(.system(size: 13)).foregroundStyle(Color.csSecondary).fixedSize(horizontal: false, vertical: true)
        }
    }
}

private struct Bar: View {
    let value: Double
    let scale: Double
    var body: some View {
        GeometryReader { g in
            ZStack(alignment: .leading) {
                Capsule().fill(Color.csRingTrack)
                Capsule().fill(Color.csOrange).frame(width: max(0, g.size.width * value / max(scale, 1e-9)))
            }
        }
        .frame(height: 5)
    }
}

/// One money-and-tokens line with a bar under it.
private struct MoneyRow: View {
    /// A task's project, in small grey type above its name.
    var project: String? = nil
    let title: String
    let sub: String?
    let usd: Double?
    let tok: Int
    let scale: Double
    var unpriced = false
    /// One more grey line under the name ("2.4M more usage not priced…"): money that leaves usage out says so.
    var note: String? = nil
    var chevron = false
    /// "Usage {N}" under the money; off for "Other", whose usage is not known.
    var showTok = true
    var body: some View {
        VStack(spacing: 7) {
            HStack(alignment: .top) {
                VStack(alignment: .leading, spacing: 2) {
                    if let p = project, !p.isEmpty, p != title {
                        Text(p).font(.system(size: 12)).foregroundStyle(Color.csSecondary).lineLimit(1)
                    }
                    // Names not bold, the project in grey not bold, the same as the phone's "Tasks, last 7 days"
                    Text(title).font(.system(size: 14)).lineLimit(1)
                    if let sub { Text(sub).font(.system(size: 12)).foregroundStyle(Color.csSecondary).lineLimit(2).fixedSize(horizontal: false, vertical: true) }
                    if let note { Text(note).font(.system(size: 12)).foregroundStyle(Color.csSecondary).fixedSize(horizontal: false, vertical: true) }
                }
                Spacer(minLength: 10)
                VStack(alignment: .trailing, spacing: 2) {
                    Text(UsageModel.money(usd)).font(.system(size: 14, weight: .bold)).monospacedDigit().fixedSize()
                    if unpriced || showTok {
                        Text(unpriced ? L("usage.unpriced") : L("usage.tokOnly %@", Fmt.tokens(tok)))
                            .font(.system(size: 12)).foregroundStyle(Color.csSecondary)
                    }
                }
                if chevron { RowChevron().padding(.top, 4) }
            }
            Bar(value: usd ?? 0, scale: scale)
        }
        .padding(.horizontal, 16).padding(.vertical, 10)
        .contentShape(Rectangle())
    }
}

private struct Divider1: View { var body: some View { Rectangle().fill(Color.csLine).frame(height: 1).padding(.leading, 16) } }

/// Bars with a hover label: the one now in solid orange, the others lighter, as on the phone.
private struct Bars: View {
    struct Item: Identifiable { let id: Int; let usd: Double; let top: String?; let bottom: String?; let bold: Bool; let tip: String; let tip2: String; let dim: Bool; let future: Bool }
    let items: [Item]
    var height: CGFloat = 120
    var gap: CGFloat = 12
    @State private var hover: Int?
    var body: some View {
        let scale = UsageModel.barScale(items.map(\.usd))
        HStack(alignment: .bottom, spacing: gap) {
            ForEach(items) { i in
                VStack(spacing: 5) {
                    if let t = i.top {
                        // Laid over, not in line, so a wide label never widens its column.
                        Color.clear.frame(height: 15).overlay(Text(t).font(.system(size: 12)).foregroundStyle(Color.csSecondary).lineLimit(1).fixedSize())
                    }
                    ZStack(alignment: .bottom) {
                        Color.clear
                        if i.future || i.usd <= 0 {
                            Rectangle().fill(i.future ? Color.csRingTrack.opacity(0.6) : Color.csDotGray).frame(height: 2)
                        } else {
                            RoundedRectangle(cornerRadius: 4, style: .continuous)
                                .fill(hover == i.id || i.bold ? Color.csOrange : Color.csSoft)
                                .frame(height: max(3, height * i.usd / scale))
                        }
                    }
                    .frame(height: height)
                    .overlay(alignment: .top) {
                        if hover == i.id {
                            VStack(spacing: 1) {
                                Text(i.tip).font(.system(size: 12, weight: .bold))
                                Text(i.tip2).font(.system(size: 12))
                            }
                            .foregroundStyle(.white).padding(.horizontal, 9).padding(.vertical, 6)
                            .background(RoundedRectangle(cornerRadius: 8).fill(Color.black.opacity(0.85)))
                            .fixedSize().offset(y: -46)
                            .allowsHitTesting(false)
                        }
                    }
                    Color.clear.frame(height: 15).overlay(
                        Text(i.bottom ?? " ").font(.system(size: 12, weight: i.bold ? .bold : .regular)).foregroundStyle(Color.csSecondary)
                            .lineLimit(1).fixedSize())
                }
                .frame(maxWidth: .infinity)
                .contentShape(Rectangle())
                .onHover { hover = $0 ? i.id : (hover == i.id ? nil : hover) }
                .zIndex(hover == i.id ? 1 : 0)
                .accessibilityElement(children: .ignore)
                .accessibilityLabel(i.tip + " " + i.tip2)
            }
        }
        .padding(.horizontal, 16).padding(.top, 14).padding(.bottom, 14)
    }
}

/// Where it went: the split bar, four rows, "Other", cache savings.
private struct WhereMoney: View {
    let report: UsageReport
    let title: String
    var note: String? = nil
    var body: some View {
        let t = report.total
        let kinds = KindColor.order.sorted { (t.byKind[$0] ?? 0) > (t.byKind[$1] ?? 0) }
        let sum = max(t.byKind.values.reduce(0, +), 1e-9)
        // One column for all four, as wide as the longest: "$12,345.67" is never cut.
        let moneyW = max(80, CGFloat(kinds.map { UsageModel.money(t.byKind[$0] ?? 0).count }.max() ?? 0) * 8.6)
        Section(title: title, note: note) {
            VStack(alignment: .leading, spacing: 11) {
                GeometryReader { g in
                    HStack(spacing: 2) {
                        ForEach(KindColor.order, id: \.self) { k in
                            Rectangle().fill(KindColor.color(k)).frame(width: max(0, (g.size.width - 6) * (t.byKind[k] ?? 0) / sum))
                        }
                    }
                }
                .frame(height: 12).clipShape(Capsule())
                ForEach(kinds, id: \.self) { k in
                    HStack(spacing: 8) {
                        RoundedRectangle(cornerRadius: 3).fill(KindColor.color(k)).frame(width: 10, height: 10)
                        Text(KindColor.name(k)).font(.system(size: 14)).fixedSize(horizontal: false, vertical: true)
                        Spacer(minLength: 8)
                        Text(Fmt.tokens(tokOf(k))).font(.system(size: 12)).foregroundStyle(Color.csSecondary).monospacedDigit()
                        Text(UsageModel.money(t.byKind[k] ?? 0)).font(.system(size: 14, weight: .bold)).monospacedDigit().fixedSize().frame(minWidth: moneyW, alignment: .trailing)
                    }
                }
                if let o = report.other {
                    HStack(spacing: 8) {
                        VStack(alignment: .leading, spacing: 1) {
                            Text(L("usage.other")).font(.system(size: 14))
                            Text(L("usage.otherNote")).font(.system(size: 12)).foregroundStyle(Color.csSecondary).fixedSize(horizontal: false, vertical: true)
                        }
                        .padding(.leading, 18)
                        Spacer(minLength: 8)
                        Text(UsageModel.money(o)).font(.system(size: 14, weight: .bold)).monospacedDigit().fixedSize()
                    }
                }
                if let nc = t.usdNoCache, let u = t.usd, nc > u {
                    VStack(alignment: .leading, spacing: 3) {
                        Text(L("usage.saved %@", UsageModel.money(nc - u))).font(.system(size: 14, weight: .bold))
                        Text(L("usage.savedNote %@", UsageModel.money(nc))).font(.system(size: 12)).foregroundStyle(Color.csSecondary)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    .padding(12).frame(maxWidth: .infinity, alignment: .leading)
                    .background(RoundedRectangle(cornerRadius: 12, style: .continuous).fill(Color.csInset))
                }
            }
            .padding(.horizontal, 16).padding(.top, 6).padding(.bottom, 16)
        }
    }
    private func tokOf(_ k: String) -> Int {
        let t = report.total.tok
        switch k {
        case "cw": return t.cacheWrite
        case "out": return t.output
        case "cr": return t.cacheRead
        default: return t.input
        }
    }
}

/// A range.
private struct RangeView: View {
    let report: UsageReport
    let range: String
    let openTask: (String) -> Void
    let all: () -> Void
    /// "Last 7 days": on every card, as on the phone; the page is long.
    private var stretch: String { UsageText.rangeName(range, recorded: UsageText.recorded(report.sinceInstall), from: UsageText.from(report)) }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            // the one total on the screen, Claude Code's own when known.
            Section {
                VStack(alignment: .leading, spacing: 4) {
                    HStack(alignment: .firstTextBaseline, spacing: 12) {
                        Text(UsageText.subtitle(range, report: report)).font(.system(size: 13)).foregroundStyle(Color.csSecondary).fixedSize(horizontal: false, vertical: true)
                        Spacer(minLength: 0)
                        Text(L("usage.apiPrice")).font(.system(size: 13)).foregroundStyle(Color.csSecondary).multilineTextAlignment(.trailing)
                    }
                    Total(usd: UsageModel.money(report.headlineUsd), sub: Fmt.flat(L("usage.tokReq %@ %@", Fmt.tokens(report.total.tokens), UsageModel.count(report.total.requests))))
                    if let note = report.uncountedNote { Text(note).font(.system(size: 13)).foregroundStyle(Color.csSecondary).fixedSize(horizontal: false, vertical: true) }
                }
                .padding(.horizontal, 16).padding(.top, 14)
                bars
            }
            if !report.byTask.isEmpty { whereMoney }
            byModel
            byProject
            WhereMoney(report: report, title: L("usage.byKind"), note: stretch)
        }
    }

    /// "Where it went": the five tasks that cost most, the rest in one line, and "Other" for what
    /// went to no task, adding up to the total above; no second total.
    @ViewBuilder private var whereMoney: some View {
        let sorted = report.topTasks
        let top = Array(sorted.prefix(5))
        let rest = Array(sorted.dropFirst(5))
        let scale = max(top.first?.usd ?? 0, report.taskOther ?? 0, rest.compactMap(\.usd).reduce(0, +), 1e-9)
        Section(title: L("usage.where"), note: stretch) {
            ForEach(top) { t in
                Button { openTask(t.taskId) } label: {
                    MoneyRow(project: Fmt.project(t.project), title: t.name, sub: report.byModel == nil ? nil : (t.models.isEmpty ? nil : t.models.joined(separator: L("usage.sep"))),
                             usd: t.usd, tok: t.tok.sum, scale: scale, note: UsageReport.unpricedNote(usd: t.usd, unpricedTok: t.unpricedTok), chevron: true)
                }
                .buttonStyle(.plain)
                if t.id != top.last?.id || !rest.isEmpty || report.taskOther != nil { Divider1() }
            }
            if !rest.isEmpty {
                Button(action: all) {
                    MoneyRow(title: L("usage.restN %lld", rest.count), sub: nil, usd: rest.compactMap(\.usd).reduce(0, +),
                             tok: rest.reduce(0) { $0 + $1.tok.sum }, scale: scale, chevron: true)
                }
                .buttonStyle(.plain)
                if report.taskOther != nil { Divider1() }
            }
            if let o = report.taskOther {
                MoneyRow(title: L("usage.other"), sub: L("usage.otherNote"), usd: o, tok: 0, scale: scale, showTok: false)
            }
        }
    }

    @ViewBuilder private var bars: some View {
        switch range {
        case "day":
            let now = report.hourNow ?? Calendar.current.component(.hour, from: .now)
            Bars(items: report.hours.map { h in
                // "0", "6", "12", "18" hour marks left out right next to "Now", so the two never touch.
                let fixed = [0, 6, 12, 18].contains(h.hour) && abs(h.hour - now) > 1
                let label: String? = h.hour == now ? L("usage.now") : fixed ? UsageText.hour(h.hour) : nil
                return .init(id: h.hour, usd: h.shownUsd, top: nil, bottom: label, bold: h.hour == now, tip: UsageText.hour(h.hour) + "  " + UsageModel.money(h.shownUsd),
                             tip2: Fmt.flat(L("usage.tokReq %@ %@", Fmt.tokens(h.tok.sum), UsageModel.count(h.requests))), dim: false, future: h.hour > now)
            }, gap: 4)
        case "month", "fortnight", "all":
            // from the install day, so "Last 16 days" has 16 bars.
            let days = UsageText.sinceInstall(report.days, report.sinceInstall)
            let since = report.sinceInstall
            Bars(items: days.enumerated().map { i, d in
                let last = i == days.count - 1
                let isSince = since != nil && d.date == since
                let label: String? = last ? L("usage.todayBar") : (i == 0 || isSince) ? d.date.map { UsageText.slash.string(from: $0) } : nil
                return .init(id: i, usd: d.shownUsd, top: nil, bottom: label, bold: last, tip: (d.date.map { UsageText.mdw.string(from: $0) } ?? d.day) + "  " + UsageModel.money(d.shownUsd),
                             tip2: Fmt.flat(L("usage.tokReq %@ %@", Fmt.tokens(d.tok.sum), UsageModel.count(d.requests))), dim: false, future: false)
            }, gap: 3)
        default:
            let days = UsageText.sinceInstall(report.days, report.sinceInstall)
            Bars(items: days.enumerated().map { i, d in
                let last = i == days.count - 1
                return .init(id: i, usd: d.shownUsd, top: UsageModel.glance(d.shownUsd), bottom: last ? L("usage.todayBar") : d.date.map { Fmt.weekday.string(from: $0) },
                             bold: last, tip: (d.date.map { UsageText.mdw.string(from: $0) } ?? d.day) + "  " + UsageModel.money(d.shownUsd),
                             tip2: Fmt.flat(L("usage.tokReq %@ %@", Fmt.tokens(d.tok.sum), UsageModel.count(d.requests))), dim: false, future: false)
            })
        }
    }

    @ViewBuilder private var byModel: some View {
        if let m = report.byModel, !m.isEmpty {
            let scale = m.compactMap(\.usd).max() ?? 1
            Section(title: L("usage.byModel"), note: stretch) {
                ForEach(m) { r in
                    let share = r.share(of: report.total.usd ?? 0)
                    MoneyRow(title: r.label, sub: share.map { $0 == "<1%" ? L("usage.under1") : L("usage.share %@", $0) } ?? "—",
                             usd: r.usd, tok: r.tok.sum, scale: scale, unpriced: !r.priced)
                    if r.id != m.last?.id { Divider1() }
                }
            }
        }
    }

    @ViewBuilder private var byProject: some View {
        if !report.byProject.isEmpty {
            let scale = report.byProject.compactMap(\.usd).max() ?? 1
            Section(title: L("usage.byProject"), note: stretch) {
                ForEach(report.byProject) { p in
                    MoneyRow(title: Fmt.project(p.project), sub: nil, usd: p.usd, tok: p.tok.sum, scale: scale, note: UsageReport.unpricedNote(usd: p.usd, unpricedTok: p.unpricedTok))
                    if p.id != report.byProject.last?.id { Divider1() }
                }
            }
        }
    }
}

/// All tasks of the range. "Total" is the page's one total, the tasks and "Other"
/// add up to it; each task says its project above its name (the project no longer
/// takes a column the name needs).
private struct AllTasks: View {
    let report: UsageReport
    let range: String
    let open: (String) -> Void
    var body: some View {
        let rows = report.topTasks
        ScrollView {
            VStack(alignment: .leading, spacing: 10) {
                // With "Models" when there is room; else without it, so the task's name keeps its room;
                // tighter at the main window's smallest (2026-11-28).
                ViewThatFits(in: .horizontal) {
                    table(rows, models: true)
                    table(rows, models: false)
                    table(rows, models: false, compact: true)
                }
                Text(L("usage.tasksFootMac")).font(.system(size: 12)).foregroundStyle(Color.csSecondary)
                    .fixedSize(horizontal: false, vertical: true).padding(.horizontal, 8)
            }
            .padding(.bottom, 12)
        }
    }
    private func table(_ rows: [TaskRow], models: Bool, compact: Bool = false) -> some View {
        VStack(spacing: 0) {
            row(nil, L("usage.colTask"), L("usage.colModels"), L("usage.colTok"), L("usage.colUsd"), head: true, models: models, compact: compact)
            ForEach(rows) { t in
                Divider1()
                Button { open(t.taskId) } label: {
                    row(Fmt.project(t.project), t.name, t.models.joined(separator: L("usage.sep")), Fmt.tokens(t.tok.sum), UsageModel.money(t.usd), head: false, models: models, compact: compact)
                }
                .buttonStyle(.plain)
            }
            if let o = report.taskOther {
                Divider1()
                row(nil, L("usage.other"), "", "—", UsageModel.money(o), head: false, models: models, compact: compact, link: false)
            }
        }
        .cardBox()
    }
    private func row(_ project: String?, _ a: String, _ c: String, _ d: String, _ e: String, head: Bool, models: Bool, compact: Bool = false, link: Bool = true) -> some View {
        HStack(spacing: compact ? 8 : 10) {
            VStack(alignment: .leading, spacing: 1) {
                if let p = project, !p.isEmpty, p != a {
                    Text(p).font(.system(size: 12, weight: .semibold)).foregroundStyle(Color.csSecondary)
                }
                Text(a).fontWeight(head ? .regular : .semibold)
            }
            .frame(minWidth: compact ? 150 : 200, maxWidth: .infinity, alignment: .leading)
            if models { Text(c).frame(width: 150, alignment: .leading) }
            Text(d).frame(width: compact ? 64 : 76, alignment: .trailing)
            // "$12,345.67" fits too.
            Text(e).frame(width: 80, alignment: .trailing).fontWeight(head ? .regular : .bold)
            RowChevron().opacity(head || !link ? 0 : 1).frame(width: 10)
        }
        .font(.system(size: head ? 12 : 13)).foregroundStyle(head ? Color.csSecondary : Color.csText)
        .lineLimit(1)
        .padding(.horizontal, 16).padding(.vertical, 10)
        .contentShape(Rectangle())
    }
}

/// One task's usage (MU6).
private struct TaskUsage: View {
    let report: UsageReport
    let open: () -> Void
    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 10) {
                Section(title: L("usage.taskTotal"), note: L("usage.apiPrice")) {
                    HStack(alignment: .bottom, spacing: 12) {
                        Total(usd: UsageModel.money(report.headlineUsd),
                              sub: Fmt.flat(L("usage.tokReq %@ %@", Fmt.tokens(report.total.tokens), UsageModel.count(report.total.requests)))
                                + (report.total.subagents > 0 ? "  " + L("usage.helpers %lld", report.total.subagents) : ""))
                        Spacer(minLength: 0)
                        // Counted from Claude's own record: numbers only, there is no task to open.
                        if report.taskId?.hasPrefix("late_") != true && report.taskId?.hasPrefix("past_") != true {
                            Button(L("usage.openTask"), action: open).buttonStyle(PillStyle(kind: .soft, height: 32, font: 13, hPad: 14)).fixedSize()
                        }
                    }
                    .padding(.horizontal, 16).padding(.bottom, 16)
                    if let note = report.uncountedNote {
                        Text(note).font(.system(size: 13)).foregroundStyle(Color.csSecondary).fixedSize(horizontal: false, vertical: true)
                            .padding(.horizontal, 16).padding(.top, -8).padding(.bottom, 16)
                    }
                }
                if let m = report.byModel, !m.isEmpty {
                    let scale = m.compactMap(\.usd).max() ?? 1
                    Section(title: L("usage.models")) {
                        ForEach(m) { r in
                            MoneyRow(title: r.label, sub: r.main ? L("usage.mainWindow") : L("usage.subagents %lld", r.subagents),
                                     usd: r.usd, tok: r.tok.sum, scale: scale, unpriced: !r.priced)
                            if r.id != m.last?.id { Divider1() }
                        }
                    }
                }
                WhereMoney(report: report, title: L("usage.byKind"))
                Section(title: L("usage.daily")) {
                    let many = report.days.count > 14
                    Bars(items: report.days.enumerated().map { i, d in
                        let last = i == report.days.count - 1 && d.date.map(Calendar.current.isDateInToday) == true
                        return .init(id: i, usd: d.usd, top: many ? nil : UsageModel.glance(d.usd),
                                     bottom: last ? L("usage.todayBar") : d.date.map { many ? UsageText.slash.string(from: $0) : Fmt.weekday.string(from: $0) },
                                     bold: last, tip: (d.date.map { UsageText.mdw.string(from: $0) } ?? d.day) + "  " + UsageModel.money(d.usd),
                                     tip2: Fmt.flat(L("usage.tokReq %@ %@", Fmt.tokens(d.tok.sum), UsageModel.count(d.requests))), dim: false, future: false)
                    }, height: 110, gap: many ? 3 : 10)
                }
                // A short month ends in its own dot ("30 nov."): one dot, not two.
                Text(L("usage.taskFoot %@", report.days.first?.date.map { Fmt.date.string(from: $0) } ?? "—"))
                    .font(.system(size: 12)).foregroundStyle(Color.csSecondary).padding(.horizontal, 8)
            }
            .padding(.bottom, 12)
        }
    }
}

/// How the price is worked out: the phone's words, the price list from the core.
private struct HowView: View {
    let report: UsageReport?
    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 10) {
                Section { words([L("usage.howBody")]).padding(.top, 14) }
                if let p = report?.prices, !p.isEmpty {
                    Section(title: L("usage.priceTitle")) {
                        // 84-wide number columns; at the main window's smallest (940×600) 66-wide (2026-11-28).
                        ViewThatFits(in: .horizontal) {
                            priceTable(p, col: 84)
                            priceTable(p, col: 66)
                            priceTable(p, col: 56)   // the page at its narrowest, beside the terminals
                        }
                        // the fine print folded, the date written as elsewhere on the page.
                        FoldDetails {
                            Text(L("usage.priceNote %@", UsageText.version(report?.pricesVersion))).fixedSize(horizontal: false, vertical: true)
                        }
                        .padding(.horizontal, 16).padding(.top, 6).padding(.bottom, 14)
                    }
                }
                Section(title: L("usage.cantTitle")) { words([UsageText.from(report).map { L("usage.cant1From %@", Fmt.date.string(from: $0)) } ?? L("usage.cant1"), L("usage.cant2"), report?.lateCounted == true ? L("usage.cant5Late") : L("usage.cant5"), L("usage.cant3"), L("usage.cant4")]) }
                Section(title: L("usage.notBill")) { words([L("usage.notBillBody")]) }
            }
            .padding(.bottom, 12)
        }
    }
    private func words(_ lines: [String]) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            ForEach(lines, id: \.self) { Text($0).font(.system(size: 14)).lineSpacing(3).fixedSize(horizontal: false, vertical: true) }
        }
        .padding(.horizontal, 16).padding(.top, 2).padding(.bottom, 16).frame(maxWidth: .infinity, alignment: .leading)
    }
    /// dollars with their sign.
    private func num(_ v: Double?) -> String {
        guard let v else { return "—" }
        return "$" + (v == v.rounded() ? String(Int(v)) : String(format: "%.2f", v))
    }
    private func priceTable(_ p: [PriceRow], col: CGFloat) -> some View {
        VStack(spacing: 0) {
            priceRow(L("usage.model"), L("usage.col_in"), L("usage.col_out"), L("usage.col_cr"), L("usage.col_cw"), head: true, col: col)
            ForEach(p) { r in
                Divider1()
                priceRow(r.label, num(r.input), num(r.output), num(r.cacheRead), num(r.cacheWrite), head: false, col: col)
            }
        }
    }
    private func priceRow(_ a: String, _ b: String, _ c: String, _ d: String, _ e: String, head: Bool, col: CGFloat) -> some View {
        HStack {
            Text(a).frame(minWidth: 84, maxWidth: .infinity, alignment: .leading)
            ForEach([b, c, d, e], id: \.self) { Text($0).frame(width: col, alignment: .trailing) }
        }
        .font(.system(size: head ? 12 : 13, weight: head ? .regular : .semibold))
        .foregroundStyle(head ? Color.csSecondary : Color.csText)
        .padding(.horizontal, 16).padding(.vertical, head ? 8 : 10)
    }
}

/// No usage yet (MU8).
private struct EmptyUsage: View {
    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(L("usage.emptyTitle")).font(.system(size: 15, weight: .bold))
            Text(L("usage.emptyBody")).font(.system(size: 13)).foregroundStyle(Color.csBody).fixedSize(horizontal: false, vertical: true)
        }
        .padding(16).frame(maxWidth: .infinity, alignment: .leading).cardBox()
    }
}
