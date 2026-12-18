// "What you did" on "Today": what was done for you, in numbers, in
// four groups — What got finished (done, merged, released), How much work (files, lines, commands), What you didn’t have to do
// (Claude's hours, auto-allowed, handled on the phone), What it used (usage, at API prices) — each a
// small heading over a row of numbers. Switches between the last day worked, the last 7 days and
// since install. Every number opens its list on the right. No records, badges, streaks or
// sharing. Counted by the computer, no Claude usage, shown with daily
// suggestions off too. A group whose numbers are all 0 still shows (the four always in the same
// places); a 0 is grey and opens nothing.

import SwiftUI

/// One number of the recap.
enum RecapMetric: String, CaseIterable, Identifiable {
    case done, merges, releases, files, lines, commands, claude, auto, phone, tokens, usd
    var id: String { rawValue }

    /// The list it opens (`lists.*`).
    var list: String {
        switch self {
        case .lines: "files"
        case .tokens, .usd: "usage"
        default: rawValue
        }
    }

    /// The stats fields it is made of, for "Counting since {date}".
    var fields: [String] {
        switch self {
        case .lines: ["lines_added", "lines_removed"]
        case .claude: ["claude_min"]
        case .usd: ["usd"]
        default: [rawValue]
        }
    }

    enum Group: String, CaseIterable { case made, work, saved, used }
    static func of(_ g: Group) -> [RecapMetric] {
        switch g {
        case .made: [.done, .merges, .releases]
        case .work: [.files, .lines, .commands]
        case .saved: [.claude, .auto, .phone]
        case .used: [.tokens, .usd]
        }
    }

    /// The number as shown; nil when not known for the stretch (「—」).
    func value(_ p: RecapPeriod) -> String? {
        guard fields.allSatisfy(p.known) else { return nil }
        let s = p.stats
        switch self {
        case .done: return Recap.count(s.done)
        case .merges: return Recap.count(s.merges)
        case .releases: return Recap.count(s.releases)
        case .files: return Recap.count(s.files)
        case .lines: return Recap.count(s.linesAdded + s.linesRemoved)
        case .commands: return Recap.count(s.commands)
        case .claude: return s.claudeMin < 60 ? Recap.count(s.claudeMin) : Fmt.num(Double(s.claudeMin) / 60, digits: 1)
        case .auto: return Recap.count(s.auto)
        case .phone: return Recap.count(s.phone)
        case .tokens: return Fmt.tokens(s.tokens)
        case .usd: return s.usd.map(UsageModel.money)
        }
    }

    /// Whether there is anything to list: a 0 opens nothing.
    func some(_ p: RecapPeriod) -> Bool {
        guard fields.allSatisfy(p.known) else { return false }
        let s = p.stats
        switch self {
        case .done: return s.done > 0
        case .merges: return s.merges > 0
        case .releases: return s.releases > 0
        case .files: return s.files > 0
        case .lines: return s.linesAdded + s.linesRemoved > 0
        case .commands: return s.commands > 0
        case .claude: return s.claudeMin > 0
        case .auto: return s.auto > 0
        case .phone: return s.phone > 0
        case .tokens: return s.tokens > 0
        case .usd: return (s.usd ?? 0) > 0
        }
    }

    /// What the number counts, under it.
    func label(_ p: RecapPeriod) -> String {
        switch self {
        case .claude: L((p.stats.claudeMin < 60 || !p.known("claude_min") ? "recap.claudeMin" : "recap.claudeHours") + (single(p) ? ".one" : ""))
        case .tokens, .usd: L("recap." + rawValue)
        default: L("recap." + rawValue + (single(p) ? ".one" : ""))
        }
    }

    /// The number shown is one of them ("1 version published"); in French anything under two.
    private func single(_ p: RecapPeriod) -> Bool {
        guard let v = value(p) else { return false }
        return v == "1" || (Fmt.numLocale.identifier.hasPrefix("fr") && (v == "0" || v.hasPrefix("1,")))
    }
}

extension Recap {
    /// A count as the app's language writes it ("1 204" in French), not by the Mac's region.
    static func count(_ n: Int) -> String { Fmt.num(n) }

    /// "Nov 28" for a `YYYY-MM-DD`.
    static func date(_ day: String) -> String {
        UsageModel.day(day).map { Fmt.date.string(from: $0) } ?? day
    }
}

/// The block in the middle column of "Today".
struct RecapBlock: View {
    let recap: Recap
    @Binding var period: RecapPeriod.Kind?
    /// The number picked (its list is on the right).
    let picked: RecapMetric?
    let pick: (RecapMetric) -> Void
    /// "Yesterday", "Friday", "Nov 28" for the last day worked.
    let dayWord: (String) -> String

    var body: some View {
        let p = current
        VStack(alignment: .leading, spacing: 8) {
            HStack(alignment: .firstTextBaseline, spacing: 7) {
                Circle().fill(Color.csGreen).frame(width: 7, height: 7)
                // The title follows the switch (as on the phone): "What you did yesterday", "What you did in the last 7 days".
                Text(title(p)).font(.system(size: 16, weight: .bold)).fixedSize(horizontal: false, vertical: true)
            }
            .padding(.horizontal, 6).padding(.top, 8)
            // "Worked out by the computer itself, uses no quota" is gone: no word about usage anywhere.
            // The three stretches; "the last day worked" named as the day it was (Yesterday, Nov 28).
            HStack(spacing: 6) {
                ForEach(recap.periods) { q in
                    Button { withAnimation(Motion.move) { period = q.kind } } label: {
                        // Long names ("7 derniers jours") take two lines rather than being cut.
                        Text(name(q)).font(.system(size: 12.5, weight: .semibold)).lineLimit(2)
                            .multilineTextAlignment(.center).fixedSize(horizontal: false, vertical: true)
                            .padding(.horizontal, 8).padding(.vertical, 5).frame(minHeight: 28)
                            .frame(maxWidth: .infinity, maxHeight: .infinity)
                            .foregroundStyle(q.kind == p.kind ? Color.csOrangeText : Color.csSecondary)
                            .background(RoundedRectangle(cornerRadius: 14, style: .continuous).fill(q.kind == p.kind ? Color.csSelected : Color.csChip))
                            .contentShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
                    }
                    .buttonStyle(.plain)
                    .accessibilityAddTraits(q.kind == p.kind ? .isSelected : [])
                }
            }
            .fixedSize(horizontal: false, vertical: true)
            if p.kind == .day, !recap.gapDays.isEmpty {
                Text(L("today.gap %@", recap.gapDays.joined(separator: "、"))).font(.system(size: 12)).foregroundStyle(Color.csSecondary).padding(.horizontal, 6)
            }
            VStack(alignment: .leading, spacing: 12) {
                ForEach(RecapMetric.Group.allCases, id: \.self) { g in group(g, p) }
            }
            .padding(12).cardBox()
        }
    }

    /// The stretch shown: the one picked, else the last day worked, else 7 days.
    var current: RecapPeriod {
        period.flatMap(recap.period) ?? recap.period(.day) ?? recap.period(.week) ?? recap.periods[0]
    }

    /// The block's title for a stretch: "What you did yesterday", "What you did on Nov 28", "What you did in the last 7 days", "What you did since install".
    func title(_ q: RecapPeriod) -> String {
        switch q.kind {
        case .day:
            if case .yesterday = TodayData.recapTitleKey(q.from, today: .now) { return L("recap.titleYesterday") }
            return L("recap.titleOn %@", Recap.date(q.from))
        case .week: return L("recap.titleWeek")
        case .all: return L("recap.titleAll")
        }
    }

    func name(_ q: RecapPeriod) -> String {
        switch q.kind {
        // A tab's name starts with a capital ("yesterday" is written for the middle of a sentence).
        case .day: { let w = dayWord(q.from); return w.prefix(1).uppercased() + w.dropFirst() }()
        case .week: L("recap.week")
        case .all: L("recap.all")
        }
    }

    private func group(_ g: RecapMetric.Group, _ p: RecapPeriod) -> some View {
        let ms = RecapMetric.of(g).filter { $0 != .usd || p.stats.usd != nil }
        let since = ms.contains { m in m.fields.contains(where: p.partly) } ? p.countingSince : nil
        let unknown = ms.contains { m in !m.fields.allSatisfy(p.known) }
        return VStack(alignment: .leading, spacing: 6) {
            Text(L("recap.g." + g.rawValue)).font(.system(size: 12.5, weight: .semibold)).foregroundStyle(Color.csSecondary)
                .accessibilityAddTraits(.isHeader)
            HStack(alignment: .top, spacing: 6) {
                ForEach(ms) { m in box(m, p) }
                // "What it used" has two numbers (one when not priced): the row keeps three columns.
                ForEach(0..<(3 - ms.count), id: \.self) { _ in Color.clear.frame(maxWidth: .infinity, maxHeight: 1) }
            }
            .fixedSize(horizontal: false, vertical: true)
            if let since {
                Text(L("recap.countingSince %@", Recap.date(since))).font(.system(size: 12)).foregroundStyle(Color.csSecondary)
                    .fixedSize(horizontal: false, vertical: true)
            } else if unknown, let since = p.countingSince {
                Text(L("recap.notCounted %@", Recap.date(since))).font(.system(size: 12)).foregroundStyle(Color.csSecondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
    }

    private func box(_ m: RecapMetric, _ p: RecapPeriod) -> some View {
        let v = m.value(p)
        let some = m.some(p)
        let on = picked == m
        return Button { pick(m) } label: {
            VStack(alignment: .leading, spacing: 2) {
                Text(verbatim: v ?? "—").font(.system(size: 19, weight: .bold)).lineLimit(1).minimumScaleFactor(0.7)
                    .foregroundStyle(some ? Color.csText : Color.csFaint)
                Text(m.label(p)).font(.system(size: 12)).foregroundStyle(Color.csSecondary)
                    .lineLimit(4).fixedSize(horizontal: false, vertical: true)
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading).padding(.horizontal, 9).padding(.vertical, 8)
            .background(RoundedRectangle(cornerRadius: 12).fill(on ? Color.csSelected : Color.csInset))
            .overlay(RoundedRectangle(cornerRadius: 12).strokeBorder(on ? Color.csOrange.opacity(0.6) : .clear, lineWidth: 1))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(!some)
        .accessibilityElement(children: .combine)
        .accessibilityHint(some ? L("recap.openHint") : "")
    }
}

/// A number's list on the right: what it counted, newest first; the files by project; a row
/// whose task is still on this computer opens it.
struct RecapList: View {
    let period: RecapPeriod
    let periodName: String
    let metric: RecapMetric
    /// Opens a task's detail: every row with a task opens it, the computer is asked for the task
    /// by its id (not looked up in the task list).
    let open: (String) -> Void
    /// A task the computer was asked for and no longer has (its record was cleared): that row is
    /// grey, says so and opens nothing.
    var gone: (String) -> Bool = { _ in false }

    var body: some View {
        let rows = period.lists[metric.list] ?? []
        PaneScroll {
            VStack(alignment: .leading, spacing: 12) {
                VStack(alignment: .leading, spacing: 4) {
                    Text(periodName).font(.system(size: 13)).foregroundStyle(Color.csSecondary)
                    Text(verbatim: (metric.value(period) ?? "—") + " " + metric.label(period)).font(.system(size: 20, weight: .bold))
                        .fixedSize(horizontal: false, vertical: true)
                    if metric == .lines || metric == .files {
                        RecapLines(add: period.stats.linesAdded, del: period.stats.linesRemoved)
                    }
                    if metric.fields.contains(where: period.partly), let s = period.countingSince {
                        Text(L("recap.countingSince %@", Recap.date(s))).font(.system(size: 12)).foregroundStyle(Color.csSecondary)
                    }
                }
                if metric.value(period) == nil, let s = period.countingSince {
                    Text(L("recap.notCounted %@", Recap.date(s))).font(.system(size: 13)).foregroundStyle(Color.csSecondary)
                        .fixedSize(horizontal: false, vertical: true)
                } else if rows.isEmpty {
                    Text(L("recap.noList")).font(.system(size: 13)).foregroundStyle(Color.csSecondary)
                        .fixedSize(horizontal: false, vertical: true)
                } else if metric == .files || metric == .lines {
                    // By project, then each task's files (the project is grouped in the detail that opens on click).
                    let groups = Dictionary(grouping: rows, by: \.project)
                    let order = rows.map(\.project).reduce(into: [String]()) { if !$0.contains($1) { $0.append($1) } }
                    ForEach(order, id: \.self) { proj in
                        VStack(alignment: .leading, spacing: 6) {
                            Text(proj.isEmpty ? "—" : Fmt.project(proj)).font(.system(size: 13, weight: .semibold)).foregroundStyle(Color.csSecondary)
                                .padding(.horizontal, 4)
                            VStack(spacing: 8) { ForEach(groups[proj] ?? []) { r in row(r, project: false) } }
                        }
                    }
                } else {
                    VStack(spacing: 8) { ForEach(rows) { r in row(r, project: true) } }
                }
                if let n = period.more[metric.list], n > 0 {
                    Text(L("recap.more %lld", n)).font(.system(size: 12)).foregroundStyle(Color.csSecondary)
                }
                if period.kind == .all, let d = period.detailFrom, d > period.from {
                    Text(L("recap.detailFrom %@", Recap.date(d))).font(.system(size: 12)).foregroundStyle(Color.csSecondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
        }
    }

    @ViewBuilder private func row(_ r: RecapRow, project: Bool) -> some View {
        let cleared = r.taskRef.map(gone) ?? false
        let go: (() -> Void)? = cleared ? nil : r.taskRef.map { ref in { open(ref) } }
        let content = HStack(alignment: .top, spacing: 10) {
            VStack(alignment: .leading, spacing: 3) {
                content(r, project: project)
                if cleared {
                    Text(L("recap.gone")).font(.system(size: 12)).foregroundStyle(Color.csFaint)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            .opacity(cleared ? 0.6 : 1)
            Spacer(minLength: 8)
            right(r).opacity(cleared ? 0.6 : 1)
            if go != nil { Text(verbatim: "›").foregroundStyle(Color.csFaint) }
        }
        .padding(.horizontal, 14).padding(.vertical, 10)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(RoundedRectangle(cornerRadius: 14, style: .continuous).fill(Color.csInset))
        if let go {
            Button(action: go) { content.contentShape(Rectangle()) }.buttonStyle(.plain).hoverable()
        } else {
            content
        }
    }

    @ViewBuilder private func content(_ r: RecapRow, project: Bool) -> some View {
        switch metric {
        case .auto, .phone:
            if let t = r.text {
                Text(verbatim: metric == .phone ? Self.answered(t) : t).font(.system(size: 13, weight: .semibold, design: metric == .auto ? .monospaced : .default))
                    .lineLimit(3).fixedSize(horizontal: false, vertical: true)
            }
            Text(verbatim: [r.name, r.project].filter { !$0.isEmpty }.joined(separator: " · "))
                .font(.system(size: 12)).foregroundStyle(Color.csSecondary).lineLimit(1)
        default:
            ItemHead(project: project ? r.project : nil, title: r.name, titleSize: 14)
        }
    }

    /// What was answered on the phone, in words (a question's pick comes as its option's
    /// words, the rest as the card's choice — `allow`, `deny`, `merge` …).
    static func answered(_ t: String) -> String {
        switch t {
        case "allow": L("recap.ans.allow")
        case "deny": L("recap.ans.deny")
        case "merge": L("recap.ans.merge")
        case "approve": L("btn.approve")
        case "reject": L("btn.reject")
        case "allow_always": L("btn.allowAlways")
        case "allow_edits": L("btn.allowEdits")
        case "release": L("recap.ans.release")
        default: t.hasPrefix("text:") ? String(t.dropFirst(5)) : t
        }
    }

    @ViewBuilder private func right(_ r: RecapRow) -> some View {
        Group {
            switch metric {
            case .files, .lines:
                VStack(alignment: .trailing, spacing: 2) {
                    if let f = r.files { Text(L("recap.nFiles %lld", f)) }
                    RecapLines(add: r.added ?? 0, del: r.removed ?? 0)
                }
            case .commands: Text(L("recap.nCommands %lld", r.n ?? 0))
            case .claude: Text(Fmt.waited(r.min ?? 0))
            case .tokens, .usd:
                VStack(alignment: .trailing, spacing: 2) {
                    Text(Fmt.tokens(r.tokens ?? 0))
                    if let u = r.usd { Text(UsageModel.money(u)) }
                }
            default:
                if let at = r.at { Text(Fmt.dayTime(at)) }
            }
        }
        .font(.system(size: 12)).foregroundStyle(Color.csSecondary).fixedSize()
    }
}

/// Lines added and removed in a number's list, "+612 −140" (as on the phone): green, then red.
struct RecapLines: View {
    let add: Int
    let del: Int
    var body: some View {
        HStack(spacing: 6) {
            Text(verbatim: "+" + Fmt.num(add)).foregroundStyle(Color.csOkFg)
            Text(verbatim: "−" + Fmt.num(del)).foregroundStyle(Color.csRedText)
        }
        .font(.system(size: 12, weight: .semibold)).lineLimit(1).fixedSize()
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(L("lines.add %lld", add) + ", " + L("lines.del %lld", del))
    }
}

// Not on "Today" for now (the code and data stay): the numbers with the list one of them opens, and where
// the suggestions come from. Put back by naming them in TodayPage's list.

/// "What you did": the numbers, and under them the list of the one that was clicked.
struct TodayRecap: View {
    let route: MainRoute
    let recap: Recap
    @State private var period: RecapPeriod.Kind?
    @State private var picked: RecapMetric?
    var body: some View {
        let block = RecapBlock(recap: recap, period: $period, picked: picked, pick: { m in withAnimation(Motion.move) { picked = picked == m ? nil : m } }, dayWord: TodaySource.dayWord)
        VStack(alignment: .leading, spacing: 10) {
            block
            if let m = picked {
                let p = block.current
                // Every row with a task opens it: the task page asks the computer for it by its id, the
                // task list is not looked at; one it no longer has comes back here grey.
                RecapList(period: p, periodName: block.name(p), metric: m, open: { ref in
                    let row = p.lists[m.list]?.first { $0.taskRef == ref }
                    route.go("task", task: ref)
                    route.taskHint = (ref, row?.name ?? "", row?.project ?? "")
                    route.todayReturn = ("recap:" + m.rawValue, period?.rawValue)
                }, gone: { route.goneTasks.contains($0) })
                .id(m.rawValue + p.id)
                .environment(\.inPlace, true).padding(14).cardBox().transition(.opacity)
            }
        }
        .onAppear {
            // Back from a task opened in a list: the same list again.
            guard let r = route.todayReturn else { return }
            picked = r.picked.flatMap { $0.hasPrefix("recap:") ? RecapMetric(rawValue: String($0.dropFirst(6))) : nil }
            period = r.period.flatMap(RecapPeriod.Kind.init(rawValue:))
            route.todayReturn = nil
        }
    }
}

/// Where the suggestions come from: when they were written, which days and how many windows were read, how many
/// left no record; opened, the rest.
struct TodaySource: View {
    let today: TodayData
    /// "Your habits" they were made with.
    let habits: [String]
    @State private var open = false

    /// "Today", "Yesterday", "Friday", "Nov 3" for a day (`YYYY-MM-DD`).
    static func dayWord(_ day: String) -> String {
        switch TodayData.recapTitleKey(day, today: .now) {
        case .today: L("today.daysToday")
        case .yesterday: L("today.daysYesterday")
        case .weekday(let w): w
        case .date(let d): d
        }
    }

    /// "Read yesterday", "Read Thursday to Sunday": the days the batch read; "Yesterday" for older batches.
    private var days: String {
        guard let from = today.readFrom else { return L("today.daysYesterday") }
        let to = today.readTo ?? from
        return from == to ? Self.dayWord(from) : L("today.daysRange %@ %@", Self.dayWord(from), Self.dayWord(to))
    }

    private var line: String {
        let at = today.generatedAt.map { TimeText.time($0) } ?? "—", empty = today.windowsEmpty ?? 0
        return empty > 0 ? L("today.written %@ %@ %lld %lld", at, days, today.windowsRead ?? 0, empty)
            : L("today.written %@ %@ %lld", at, days, today.windowsRead ?? 0)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Button { withAnimation(Motion.move) { open.toggle() } } label: {
                HStack {
                    Text(Fmt.flat(line)).font(.system(size: 12)).foregroundStyle(Color.csSecondary).fixedSize(horizontal: false, vertical: true)
                    Spacer(minLength: 8)
                    RowChevron(open: open)
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            if open {
                Text(L("today.sourceBody %lld %lld", today.windowsRead ?? 0, today.windowsEmpty ?? 0)).font(.system(size: 14)).fixedSize(horizontal: false, vertical: true)
                // What it learned from you.
                if let n = today.feedbackCount, n > 0 { Text(L("today.feedbackUsed %lld", n)).font(.system(size: 14)).fixedSize(horizontal: false, vertical: true) }
                if !habits.isEmpty {
                    Text(L("today.habitsUsed")).font(.system(size: 14, weight: .semibold))
                    ForEach(habits, id: \.self) { Text($0).font(.system(size: 13)).foregroundStyle(Color.csSecondary).fixedSize(horizontal: false, vertical: true) }
                }
                if !today.skippedNotes.isEmpty {
                    Text(L("today.skipped")).font(.system(size: 14, weight: .semibold))
                    ForEach(today.skippedNotes, id: \.self) { Text($0).font(.system(size: 13)).foregroundStyle(Color.csSecondary) }
                }
            }
        }
        .padding(14).cardBox()
    }
}
