// The usage page's data (schema 2, the same `usage` the
// phones get, plus the Mac's `hours` / `hour_now` for today and `periods` for the middle column). Decoded leniently: an old or odd report shows as "no usage yet".

import Foundation

struct Tok: Equatable, Sendable {
    var input = 0, output = 0, cacheRead = 0, cacheWrite = 0
    init() {}
    init(_ j: JSON) {
        input = j["in"].int ?? 0
        output = j["out"].int ?? 0
        cacheRead = j["cr"].int ?? 0
        cacheWrite = j["cw"].int ?? 0
    }
    var sum: Int { input + output + cacheRead + cacheWrite }
}

struct UsageTotal: Equatable, Sendable {
    var tok = Tok()
    var usd: Double?
    var byKind: [String: Double] = [:]
    var usdNoCache: Double?
    var requests = 0
    var subagents = 0
    /// The tokens of models the price list has not got: their money is not in `usd` (`unpriced_tok`).
    var unpricedTok = 0
    var tokens: Int { tok.sum }
    init() {}
    init(_ j: JSON) {
        tok = Tok(j["tok"])
        usd = j["usd"].double
        unpricedTok = max(0, j["unpriced_tok"].int ?? 0)
        for k in ["in", "out", "cr", "cw"] { if let v = j["usd_by_kind"][k].double { byKind[k] = v } }
        usdNoCache = j["usd_no_cache"].double
        requests = j["requests"].int ?? 0
        subagents = j["subagents"].int ?? 0
    }
}

struct UsageDay: Equatable, Sendable, Identifiable {
    var id: String { day }
    var day: String
    var date: Date?
    var tok: Tok
    var usd: Double
    var officialUsd: Double?
    var requests: Int
    /// The day's tokens the price list had no model for (their money is not in `usd`).
    var unpricedTok = 0
    /// The bar's money: Claude Code's own number for the day when known, else ours.
    var shownUsd: Double { officialUsd ?? usd }
}

struct UsageHour: Equatable, Sendable, Identifiable {
    var id: Int { hour }
    var hour: Int
    var tok: Tok
    var usd: Double
    var officialUsd: Double?
    var requests: Int
    var unpricedTok = 0
    var shownUsd: Double { officialUsd ?? usd }
}

struct ModelRow: Equatable, Sendable, Identifiable {
    var id: String { model }
    var model: String
    var label: String
    var priced: Bool
    var tok: Tok
    var usd: Double?
    var main: Bool
    var subagents: Int
    /// "{percent} of total", `<1%` under one percent, nil when not priced.
    func share(of total: Double) -> String? {
        guard priced, let usd else { return nil }
        return UsageModel.share(usd, of: total)
    }
}

struct ProjectRow: Equatable, Sendable, Identifiable {
    var id: String { project }
    var project: String
    var tok: Tok
    var usd: Double?
    var unpricedTok = 0
}

struct TaskRow: Equatable, Sendable, Identifiable {
    var id: String { taskId }
    var taskId: String
    var name: String
    var project: String
    var branch: String?
    var tok: Tok
    var usd: Double?
    var models: [String]
    var subagents: Int
    var unpricedTok = 0
}

struct PriceRow: Equatable, Sendable, Identifiable {
    var id: String { model }
    var model: String
    var label: String
    var input: Double?, output: Double?, cacheRead: Double?, cacheWrite: Double?
}

struct UsageQuota: Equatable, Sendable {
    struct One: Equatable, Sendable { var pct: Int; var resetAt: Date? }
    var h5: One?
    var d7: One?
}

struct UsageReport: Equatable, Sendable {
    var range = "week"
    var taskId: String?
    /// The first day counted: the install day, or the first day read from before it out of Claude's own
    /// record (`counted_from`). Every stretch and grey bar goes by it.
    var sinceInstall: Date?
    /// Claude Code runs without the plugin are counted from Claude's own record (`late_counted`).
    var lateCounted = false
    /// The install day itself.
    var installDay: Date?
    /// The usage from before the install was read: "Since {date}", not "Since install".
    var readBefore: Bool { if let s = sinceInstall, let i = installDay { s < i } else { false } }
    var hasData = false
    var pricesVersion: String?
    var quota = UsageQuota()
    var total = UsageTotal()
    var officialUsd: Double?
    var days: [UsageDay] = []
    var hours: [UsageHour] = []
    var hourNow: Int?
    /// nil when some request had no model name: the block is left out.
    var byModel: [ModelRow]?
    var byProject: [ProjectRow] = []
    var byTask: [TaskRow] = []
    var prices: [PriceRow] = []

    init() {}
    init(_ j: JSON) {
        guard j["schema"].int == 2 else { return }
        range = j["range"].string ?? "week"
        taskId = j["task_id"].string
        installDay = UsageModel.day(j["since_install"].string)
        sinceInstall = UsageModel.day(j["counted_from"].string) ?? installDay
        lateCounted = j["late_counted"].bool ?? false
        hasData = j["has_data"].bool ?? false
        pricesVersion = j["prices_version"].string
        for (k, path) in [("h5", \UsageQuota.h5), ("d7", \UsageQuota.d7)] {
            if let p = j["quota"][k]["pct_left"].int { quota[keyPath: path] = .init(pct: p, resetAt: ISO.date(j["quota"][k]["reset_at"].string)) }
        }
        total = UsageTotal(j["total"])
        officialUsd = j["official_usd"].double
        days = j["days"].array.map { d in
            UsageDay(day: d["day"].string ?? "", date: UsageModel.day(d["day"].string), tok: Tok(d["tok"]), usd: d["usd"].double ?? 0,
                     officialUsd: d["official_usd"].double, requests: d["requests"].int ?? 0, unpricedTok: max(0, d["unpriced_tok"].int ?? 0))
        }
        hours = j["hours"].array.map { h in
            UsageHour(hour: h["hour"].int ?? 0, tok: Tok(h["tok"]), usd: h["usd"].double ?? 0, officialUsd: h["official_usd"].double, requests: h["requests"].int ?? 0)
        }
        hourNow = j["hour_now"].int
        if case .arr(let a) = j["by_model"] {
            byModel = a.map { m in
                ModelRow(model: m["model"].string ?? "", label: ModelName.label(m["label"].string, model: m["model"].string) ?? "", priced: m["priced"].bool ?? (m["usd"].double != nil),
                         tok: Tok(m["tok"]), usd: m["usd"].double, main: m["main"].bool ?? false, subagents: m["subagents"].int ?? 0)
            }
        }
        byProject = j["by_project"].array.map {
            ProjectRow(project: $0["project"].string ?? "", tok: Tok($0["tok"]), usd: $0["usd"].double, unpricedTok: max(0, $0["unpriced_tok"].int ?? 0))
        }
        byTask = j["by_task"].array.map { t in
            TaskRow(taskId: t["task_id"].string ?? "", name: t["name"].string ?? "", project: t["project"].string ?? "", branch: t["branch"].string,
                    tok: Tok(t["tok"]), usd: t["usd"].double, models: t["models"].array.compactMap(\.string), subagents: t["subagents"].int ?? 0,
                    unpricedTok: max(0, t["unpriced_tok"].int ?? 0))
        }
        prices = j["prices"].array.map { p in
            PriceRow(model: p["model"].string ?? "", label: p["label"].string ?? "", input: p["in"].double, output: p["out"].double,
                     cacheRead: p["cr"].double, cacheWrite: p["cw"].double)
        }
    }

    /// The big money: Claude Code's own total when known, else ours.
    var headlineUsd: Double? { officialUsd ?? total.usd }
    /// The usage the big money leaves out (models the price list has not got), as the phone's `uncountedTok`: a day
    /// shown at Claude Code's own figure has it all; of the days shown at ours, their unpriced tokens. One task has no
    /// figure of Claude Code's: all its unpriced tokens. 0 = nothing left out.
    var uncountedTok: Int {
        if taskId != nil { return officialUsd == nil ? total.unpricedTok : 0 }
        return days.reduce(0) { $0 + ($1.officialUsd == nil ? $1.unpricedTok : 0) }
    }
    /// The line under the big money when some usage is not in it; nil when all is.
    var uncountedNote: String? { uncountedTok > 0 ? L("usage.unpricedPart %@", Fmt.tokens(uncountedTok)) : nil }
    /// The line under one row (a task, a project) whose money leaves usage out: all of it, or part.
    static func unpricedNote(usd: Double?, unpricedTok: Int) -> String? {
        guard unpricedTok > 0 else { return nil }
        return usd == nil ? L("usage.unpricedAll") : L("usage.unpricedPart %@", Fmt.tokens(unpricedTok))
    }
    /// "Other": Claude Code's total minus ours, only when it is more.
    var other: Double? {
        guard let o = officialUsd, let u = total.usd, o > u else { return nil }
        return o - u
    }
    /// The tasks' money added up.
    var taskSum: Double { byTask.compactMap(\.usd).reduce(0, +) }
    /// "Other" among the tasks: the big number less what went to tasks, so the tasks and
    /// this line add up to the one total on the screen; nil when nothing is left over.
    var taskOther: Double? {
        guard let h = headlineUsd else { return nil }
        let o = h - taskSum
        return o >= 0.005 ? o : nil
    }
    /// Highest money first, then tokens.
    var topTasks: [TaskRow] {
        byTask.sorted { ($0.usd ?? -1, $0.tok.sum) > ($1.usd ?? -1, $1.tok.sum) }
    }
}

/// The page's data from the core's `main`: the report for the range (or task) asked, and the
/// middle column's three periods.
struct UsagePageData: Equatable, Sendable {
    struct Period: Equatable, Sendable { var tok: Int; var usd: Double?; var requests: Int }
    var range: String
    var taskId: String?
    var report: UsageReport
    var periods: [String: Period]
    /// The core sent the numbers, not just the page's name (`openMain` alone sends no report).
    var loaded: Bool

    init?(_ main: JSON) {
        guard main["page"].string == "usage" else { return nil }
        range = main["range"].string ?? "week"
        taskId = main["task_id"].string
        report = UsageReport(main["usage"])
        loaded = main["usage"]["schema"].int == 2
        var p: [String: Period] = [:]
        for k in ["day", "week", "month"] where !main["periods"][k].isNull {
            let x = main["periods"][k]
            p[k] = Period(tok: x["tok"].int ?? 0, usd: x["usd"].double, requests: x["requests"].int ?? 0)
        }
        periods = p
    }
}

enum UsageModel {
    nonisolated(unsafe) private static let dayFmt: DateFormatter = {
        let f = DateFormatter()
        f.calendar = Calendar(identifier: .gregorian)
        f.locale = Locale(identifier: "en_US_POSIX")
        f.dateFormat = "yyyy-MM-dd"
        return f
    }()

    static func day(_ s: String?) -> Date? { s.flatMap { dayFmt.date(from: $0) } }

    /// Money `$8.88` (with thousands commas), «—» when not priced.
    static func money(_ v: Double?) -> String {
        guard let v else { return "—" }
        let f = NumberFormatter()
        f.locale = Locale(identifier: "en_US")
        f.numberStyle = .decimal
        f.minimumFractionDigits = 2
        f.maximumFractionDigits = 2
        return "$" + (f.string(from: NSNumber(value: v)) ?? String(format: "%.2f", v))
    }

    /// For a glance (the home page's line, over the bars): from a hundred on without the cents, "$674""$1,204".
    static func glance(_ v: Double?) -> String {
        guard let v, v >= 99.995 else { return money(v) }
        return "$" + Fmt.num(Int(v.rounded()), locale: Locale(identifier: "en_US"))
    }

    /// Usage as everywhere else: units of 10^4 and 10^8 (wan, yi) in Chinese, Japanese and Korean, M and K in
    /// the other languages (`Fmt.tokens`); kept as a name for the usage page's callers.
    static func tokens(_ n: Int) -> String { Fmt.tokens(n) }

    static func count(_ n: Int) -> String {
        Fmt.num(n)   // "1 855" in French, as the other numbers
    }

    /// "{N}% of total", rounded; `<1%` when under one percent.
    static func share(_ part: Double, of total: Double) -> String {
        guard total > 0 else { return "<1%" }
        let p = part / total * 100
        return p < 1 ? "<1%" : Fmt.percent(Int(p.rounded()))
    }

    /// The tallest bar's value; 1 when there is nothing, so nothing divides by zero.
    static func barScale(_ v: [Double]) -> Double { max(v.max() ?? 0, 0) > 0 ? v.max()! : 1 }
}
