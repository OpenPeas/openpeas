// A task's conversation (one line in time order, the steps between two
// sentences folded into a line you open, no thinking shown): what you said,
// what Claude said along the way, set as it is meant, what it did in between, how each turn ended, and under it the one
// place that says what it does now. Same rules as the phone (apps/mobile screens/task/timeline.ts).

import AppKit
import SwiftUI

enum Timeline {
    enum Kind: String, Equatable { case run, read, search, edit, agent, web }

    /// One step, in the folded line or opened.
    struct Step: Equatable {
        var kind: Kind
        var at: Date?
        var command: String? = nil
        var explain: CmdExplain? = nil
        var file: String? = nil
        var what: String? = nil
        var error = false
    }

    /// What is going on now, at the bottom: a command running, a helper out.
    struct Live: Equatable {
        var kind: Kind
        var since: Date?
        var command: String? = nil
        var explain: CmdExplain? = nil
        var what: String? = nil
    }

    enum Item: Equatable {
        /// What was said, or a note line; `queued`: your latest message, typed in the window itself, waits until it is
        /// done with what it does.
        case message(Message, queued: Bool)
        /// Words sent from here that the conversation does not have yet.
        case pending(Outbox.Line)
        /// The steps between two sentences.
        case fold(id: String, steps: [Step])
        /// How a turn ended.
        case end(Message)
        /// The last turn's checklist, all done, where it was done: one line, opened on a click.
        case list(ChecklistInfo)
    }

    /// The checklist is the last turn's ("3/3 All done" left at the bottom while it went on with
    /// something else): every step done, and a turn started after it last changed. One not done stays where it is.
    static func stale(_ list: ChecklistInfo?, lastTurnAt: Date?) -> Bool {
        guard let list, !list.items.isEmpty, list.items.allSatisfy({ $0.status == "completed" }),
              let changed = list.changed, let turn = lastTurnAt else { return false }
        return turn.timeIntervalSince(changed) > 1
    }

    /// How many entries of the conversation are shown (notes count too).
    static let shown = 60

    static func isTurnEnd(_ m: Message) -> Bool { m.who == "note" && m.kind == "turn" }

    /// `pending`: words sent from here not in the conversation yet, at the time they were sent. `from`: the first message
    /// shown so far stays the first while the page is open, so that what is on the screen does not move up as more comes
    ///.
    static func build(_ d: Detail, busy: Bool, window: String, running: [CommandsBlock.Row], pending: [Outbox.Line] = [], from: Date? = nil, oldList: ChecklistInfo? = nil) -> [Item] {
        // Each where it was said; what was sent from a phone where it was sent, not where the window took it.
        let kept = d.messages.enumerated().filter { isTurnEnd($0.element) || $0.element.shape != .hidden }
            .sorted { ($0.element.when ?? .distantPast, $0.offset) < ($1.element.when ?? .distantPast, $1.offset) }.map(\.element)
        var msgs = Array(kept.suffix(shown))
        if let from, let i = kept.firstIndex(where: { ($0.when ?? .distantPast) >= from }), i < kept.count - msgs.count { msgs = Array(kept[i...]) }
        let mine = pending.filter { !Outbox.inConversation($0, d) }
        // Steps from before the first message shown belong to what is not shown.
        let cutoff = (d.earlier > 0 || kept.count > msgs.count) ? msgs.first?.when : nil

        // What still runs is said once, under the conversation (`NowLines`).
        var steps: [Step] = d.commands.compactMap { c in
            if running.contains(where: { $0.command == c.command && $0.at == c.at }) { return nil }
            return Step(kind: .run, at: c.at, command: c.command, explain: c.explain, error: c.error)
        }
        for s in d.steps {
            guard let k = Kind(rawValue: s.kind), !(k == .agent && s.doneAt == nil && busy) else { continue }
            steps.append(Step(kind: k, at: s.at, file: s.file, what: s.what, error: s.error))
        }
        if let cutoff { steps.removeAll { ($0.at ?? .distantPast) < cutoff } }

        // In time order; on the same moment the words come before the step they announce.
        enum Entry { case msg(Message), mine(Outbox.Line), step(Step), list(ChecklistInfo) }
        var entries: [(Date, Int, Int, Entry)] = []
        for (i, m) in msgs.enumerated() { entries.append((m.when ?? .distantPast, 0, i, .msg(m))) }
        for (i, l) in mine.enumerated() { entries.append((l.at, 0, msgs.count + i, .mine(l))) }
        for (i, s) in steps.enumerated() { entries.append((s.at ?? .distantPast, 1, i, .step(s))) }
        if let oldList, let at = oldList.changed { entries.append((at, 2, 0, .list(oldList))) }
        entries.sort { ($0.0, $0.1, $0.2) < ($1.0, $1.1, $1.2) }

        let lastYou = msgs.lastIndex { $0.who == "you" }
        let queued: Bool = {
            // Words from a phone or this Mac are written into the conversation the moment the window takes them: they are
            // in, never waiting.
            guard let i = lastYou, msgs[i].via != "phone", busy, let t = d.turnStartedAt, let at = msgs[i].at, !["stopped", "closed", "collapsed"].contains(window) else { return false }
            // Claude said something since: it has seen it. A turn that started after it (or with it) is the one doing it.
            return !msgs[(i + 1)...].contains { $0.who == "claude" } && t.addingTimeInterval(1) < at
        }()

        var items: [Item] = []
        var group: [Step] = []
        func flush() {
            guard !group.isEmpty else { return }
            // Named by its first step, not by where it is: the same group keeps its name (and stays open) as the
            // conversation grows above or below it.
            items.append(.fold(id: "fold-\(group[0].at?.timeIntervalSince1970 ?? 0)-\(group[0].kind.rawValue)", steps: group))
            group = []
        }
        for (_, _, i, e) in entries {
            switch e {
            case .step(let s): group.append(s)
            case .mine(let l):
                flush()
                items.append(.pending(l))
            case .list(let l):
                flush()
                items.append(.list(l))
            case .msg(let m):
                flush()
                if isTurnEnd(m) { items.append(.end(m)) }
                else { items.append(.message(m, queued: i == lastYou && queued)) }
            }
        }
        flush()
        return items
    }

    /// "Copy", "Share" under each turn (as the phone's timeline.ts turnReplies): a part is what
    /// Claude said between one thing you said and the next (words sent from here not in the conversation yet count as
    /// yours), in order, each as it is on the screen (`MD.copyText`), a blank line between them; commands, checklists,
    /// pictures and note lines are not in it. Keyed by where the part's last words are in `items`.
    /// Not while it is still at work: while `busy`, only the parts said before this turn began (`turnStart`), or before
    /// the last "turn ended" line; a part before words you put in while it worked is this turn's too and waits until the
    /// whole turn is done. Knowing neither (an old conversation with no turn lines), none while busy. None for a part in
    /// which Claude said nothing.
    static func replies(_ items: [Item], busy: Bool, turnStart: Date? = nil) -> [Int: String] {
        let lastEnd = items.lastIndex { if case .end = $0 { true } else { false } } ?? -1
        func done(_ i: Int) -> Bool {
            if !busy || i < lastEnd { return true }
            guard let start = turnStart, case .message(let m, _) = items[i], let at = m.when ?? m.at else { return false }
            return at < start
        }
        var out: [Int: String] = [:], said: [String] = [], last = -1
        func close() {
            if last >= 0, !said.isEmpty, done(last) { out[last] = said.joined(separator: "\n\n") }
            said = []; last = -1
        }
        for (i, it) in items.enumerated() {
            switch it {
            case .pending: close()
            case .message(let m, _) where m.who == "you": close()
            case .message(let m, _) where m.who == "claude":
                let words = MD.copyText(m.text)
                guard !words.isEmpty else { continue }
                said.append(words); last = i
            default: continue
            }
        }
        close()
        return out
    }

    /// Each item's name for the list, the same as long as it is the same thing (not where it is): drawn again only when
    /// it changed, nothing redrawn when one comes or goes above it.
    static func ids(_ items: [Item]) -> [String] {
        var seen: [String: Int] = [:]
        return items.map { it in
            let base: String = switch it {
            case .message(let m, _): "m|\(m.when?.timeIntervalSince1970 ?? 0)|\(m.who)|\(m.kind ?? "")|\(m.text.prefix(40))"
            case .pending(let l): "p|\(l.id)"
            case .fold(let id, _): id
            case .end(let m): "e|\(m.at?.timeIntervalSince1970 ?? 0)"
            case .list(let l): "l|\(l.changed?.timeIntervalSince1970 ?? 0)"
            }
            let n = seen[base, default: 0]
            seen[base] = n + 1
            return n == 0 ? base : base + "#\(n)"
        }
    }

    /// What goes on now: the commands running, the helpers out.
    static func live(_ d: Detail?, task: TaskItem) -> [Live] {
        CommandsBlock.running(d, task: task).map { Live(kind: .run, since: $0.at, command: $0.command, explain: $0.explain) }
            + (d?.steps ?? []).filter { $0.kind == "agent" && $0.doneAt == nil }.map { Live(kind: .agent, since: $0.at, what: $0.what) }
    }

    /// The times in the middle of the conversation, as in Messages: after twenty minutes of nothing, or on another day;
    /// today the time alone. One for each item, nil where there is none.
    static func marks(_ items: [Item], now: Date = Date()) -> [String?] {
        var last: Date?
        let cal = Calendar.current
        return items.map { it in
            let said: Date? = switch it {
            case .message(let m, _) where m.who != "note": m.when
            case .pending(let l): l.at
            default: nil
            }
            guard let at = said else { return nil }
            defer { last = at }
            if let last, at.timeIntervalSince(last) < 20 * 60, cal.isDate(last, inSameDayAs: at) { return nil }
            return cal.isDate(at, inSameDayAs: now) ? Fmt.time.string(from: at) : Fmt.dayTime(at)
        }
    }

    /// "Ran 3 commands, changed 2 files, read 8 files": commands, then files changed and read (each
    /// file once), searches, helpers, web lookups.
    static func summary(_ steps: [Step]) -> String {
        func distinct(_ k: Kind) -> Int {
            let s = steps.filter { $0.kind == k }
            return Set(s.compactMap(\.file)).count + s.filter { $0.file == nil }.count
        }
        let counts: [(String, Int)] = [
            ("fold.run %lld", steps.filter { $0.kind == .run }.count),
            ("fold.edit %lld", distinct(.edit)),
            ("fold.read %lld", distinct(.read)),
            ("fold.search %lld", steps.filter { $0.kind == .search }.count),
            ("fold.agent %lld", steps.filter { $0.kind == .agent }.count),
            ("fold.web %lld", steps.filter { $0.kind == .web }.count),
        ]
        let text = counts.filter { $0.1 > 0 }.map { L($0.0, $0.1) }.joined(separator: L("fold.sep"))
        return text.prefix(1).uppercased() + text.dropFirst()
    }

    /// How a turn ended: "Done  took 18 min" (was "This turn is finished"), "This turn was stopped  worked 2 min".
    static func endLine(_ m: Message) -> String {
        let took = m.ms.map { Dur.rough(Double($0) / 1000) }
        if m.outcome == "stopped" { return Fmt.flat(took.map { L("end.stopped %@", $0) } ?? L("end.stoppedQuick")) }
        // An error stop is not "done" (Claude's reason is `error`, without saying which kind)
        if m.reason == "error" { return Fmt.flat(took.map { L("end.failed %@", $0) } ?? L("end.failedQuick")) }
        return Fmt.flat(took.map { L("end.done %@", $0) } ?? L("now.turnDone"))
    }
}

/// Lengths of time for the conversation: `clock` with seconds (the heartbeat), `rough` without
/// under an hour past the first minute (a turn's end).
enum Dur {
    static func clock(_ secs: Double) -> String {
        let s = max(0, Int(secs))
        if s < 60 { return L("dur.s %lld", s) }
        if s < 3600 { return L("dur.ms %lld %lld", s / 60, s % 60) }
        return L("dur.hm %lld %lld", s / 3600, s % 3600 / 60)
    }
    static func rough(_ secs: Double) -> String {
        let s = max(0, Int(secs))
        if s < 60 { return L("dur.s %lld", s) }
        if s < 3600 { return L("dur.m %lld", s / 60) }
        return L("dur.hm %lld %lld", s / 3600, s % 3600 / 60)
    }
}

/// The conversation itself. Drawn again only when something in it changed, not with every sign of life; each item
/// by its own name, so that one coming in redraws only itself.
struct TimelineBlock: View, Equatable {
    let detail: Detail
    let busy: Bool
    let window: String
    let running: [CommandsBlock.Row]
    /// Words sent from here not in the conversation yet, and what the computer said of each (by request id).
    var pending: [Outbox.Line] = []
    var outcomes: [String: String] = [:]
    /// What commands printed that ran but whose result did not go to Claude, by `msg_id` ([`Said.output`]).
    var outputs: [String: String] = [:]
    var again: (Outbox.Line) -> Void = { _ in }
    /// "Run" in Claude's words: runs the command in the task's window.
    var run: ((String) -> Void)? = nil
    /// The task was open before CouchShip came: only then the line on top says the rest is in the window
    /// (a task started here, from the phone or the Mac, has nothing earlier).
    var beforeInstall = true
    /// The last turn's checklist, done, folded where it was done.
    var oldList: ChecklistInfo? = nil
    /// The window closed or put away: words that wait for it say "It’ll read this when the window is back", with nothing to click.
    var away = false
    /// The words the line of a task at work is drawn for already: on their way and with the
    /// computer while it wakes the window are not said again under them.
    var quiet: UUID? = nil
    /// "Send now": the one line that carries it ([`SendNow.line`]), and what a click does.
    var sendNowFor: UUID? = nil
    var sendNow: (Outbox.Line) -> Void = { _ in }
    /// The people's sentences and matters' cards of this window (task-people.md), woven in by time; the store and
    /// task they act on.
    var people: [TalkRow] = []
    var peopleStore: StateStore? = nil
    var taskId = ""
    @State private var open: Set<String> = []
    /// The first message shown when the page opened: it stays the first.
    @State private var from: Date?

    /// The line on top when a task's conversation could not be read from Claude's own record; nil when it was, or for other tasks.
    static func pastLine(_ past: String?) -> String? {
        switch past {
        case "reading": L("detail.pastReading")
        case "none": L("detail.pastNone")
        case "failed": L("detail.pastFailed")
        case "unsupported": L("detail.pastUnsupported")
        default: nil
        }
    }

    nonisolated static func == (a: TimelineBlock, b: TimelineBlock) -> Bool {
        a.detail == b.detail && a.busy == b.busy && a.window == b.window && a.running == b.running && a.pending == b.pending && a.outcomes == b.outcomes && a.outputs == b.outputs
            && a.beforeInstall == b.beforeInstall && a.oldList == b.oldList && a.away == b.away && a.quiet == b.quiet && a.sendNowFor == b.sendNowFor
            && a.people == b.people
    }

    /// Where the people's rows go among the conversation's (TaskCards.weave): by time; a card that moved stays at the
    /// end under Claude's work until I next speak.
    static func woven(_ people: [TalkRow], _ items: [Timeline.Item]) -> (before: [Int: [TalkRow]], tail: [TalkRow]) {
        guard !people.isEmpty else { return ([:], []) }
        let times: [Double] = items.map { i in
            if case .message(let m, _) = i, let w = m.when { return w.timeIntervalSince1970 * 1000 }
            return .nan
        }
        let you: [Bool] = items.map { i in
            switch i {
            case .message(let m, _): m.who == "you"
            case .pending: true
            default: false
            }
        }
        return TaskCards.weave(people, at: \.at, card: \.isCard, times: times, you: you)
    }

    var body: some View {
        let items = Timeline.build(detail, busy: busy, window: window, running: running, pending: pending, from: from, oldList: oldList)
        let marks = Timeline.marks(items), ids = Timeline.ids(items), replies = Timeline.replies(items, busy: busy, turnStart: detail.turnStartedAt)
        VStack(alignment: .leading, spacing: 14) {
            // Where the earlier ones are: in the window itself, up its scroll. Only when there are some: cut off here, or the task was open before CouchShip came.
            // A task from before CouchShip: read from Claude's own record, shown whole; when it cannot
            // be, one line says why.
            if detail.earlier > 0 { center(L("detail.earlierWhere %lld", detail.earlier)) } else if let line = Self.pastLine(detail.past) { center(line) } else if beforeInstall && detail.past != "read" { center(L("detail.sinceInstallOnly")) }
            let woven = Self.woven(people, items)
            ForEach(Array(ids.enumerated()), id: \.element) { i, _ in
                if let ps = woven.before[i], let peopleStore { ForEach(ps) { TalkRowView(row: $0, store: peopleStore, task: taskId) } }
                if let m = marks[i] { center(m) }
                switch items[i] {
                case .message(let m, let queued):
                    message(m, queued: queued)
                    // A turn done: under its last words, "Copy", "Share" the whole of it.
                    if let r = replies[i] { ReplyActions(text: r).padding(.top, -8) }
                case .pending(let l): mine(l)
                case .fold(let id, let steps): fold(id: id, steps: steps)
                case .end(let m): endLine(m)
                case .list(let l): DoneList(list: l)
                }
            }
            // Its answer as it is written: last, set as its finished words are; when the
            // step ends those words come into the conversation in this same place and this goes.
            if let words = Self.liveWords(detail, busy: busy) { Markdown(text: words) }
            if let peopleStore { ForEach(woven.tail) { TalkRowView(row: $0, store: peopleStore, task: taskId) } }
        }
        .onAppear {
            if from == nil, let first = items.lazy.compactMap({ if case .message(let m, _) = $0 { m.when } else { nil } }).first { from = first }
            // Screenshots: every folded line opened.
            if Arg.has("-CouchShipOpenFolds") { open = Set(items.compactMap { if case .fold(let id, _) = $0 { id } else { nil } }) }
        }
    }

    /// The words it is writing now (the phone's `liveWords`): only while it is at work; not when the conversation already
    /// ends with the same words.
    static func liveWords(_ d: Detail, busy: Bool) -> String? {
        guard busy, let l = d.live, l.phase == "writing" else { return nil }
        let words = (l.text ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        guard !words.isEmpty else { return nil }
        if let last = d.messages.last, last.who == "claude", last.text.trimmingCharacters(in: .whitespacesAndNewlines) == words { return nil }
        return words
    }

    /// Words sent from here on their way: the bubble at once, where it was sent, how far they got under it
    /// (waiting in the window, 「It’ll read this once it finishes what it’s on · Send now」, the link on the last sentence only).
    private func mine(_ l: Outbox.Line) -> some View {
        VStack(alignment: .trailing, spacing: 5) {
            if !l.text.isEmpty { mineBubble(Text(verbatim: l.text)) }
            // What goes with them, as it will show once the window has it.
            let pics = l.files.filter(Picked.isPicture)
            if !pics.isEmpty { FlowLayout(spacing: 6, trailing: true) { ForEach(pics, id: \.self) { LocalThumb(url: $0) } } }
            ForEach(l.files.filter { !Picked.isPicture($0) }, id: \.self) { FileChip(name: $0.lastPathComponent) }
            ReceiptLine(line: l, outcome: l.msgId.flatMap { outcomes[$0] }, busy: busy, away: away,
                        sendNow: l.id == sendNowFor && !away && l.msgId != nil ? { sendNow(l) } : nil,
                        quiet: l.id == quiet, output: l.msgId.flatMap { outputs[$0] }) { again(l) }
        }
        .padding(.leading, 50)
        .frame(maxWidth: .infinity, alignment: .trailing)
    }

    private func mineBubble(_ t: Text) -> some View {
        t.font(.system(size: 15)).lineSpacing(2.5).textSelection(.enabled)
            .padding(.horizontal, 14).padding(.vertical, 9)
            .background(RoundedRectangle(cornerRadius: 17, style: .continuous).fill(Color.csMine))
            .fixedSize(horizontal: false, vertical: true)
    }

    private func center(_ t: String) -> some View {
        Text(t).font(.system(size: 12, weight: .medium)).foregroundStyle(Color.csSecondary).multilineTextAlignment(.center)
            .fixedSize(horizontal: false, vertical: true).frame(maxWidth: .infinity)
    }

    /// When it was said, and for one's own words from where: on hover.
    private func tip(_ m: Message) -> String {
        let at = m.at.map(Fmt.dayTime) ?? ""
        return m.who == "you" ? Fmt.flat(L(m.via == "phone" ? "detail.fromPhone %@" : "detail.fromPc %@", at)) : at
    }

    @ViewBuilder private func message(_ m: Message, queued: Bool) -> some View {
        switch m.shape {
        case .hidden: EmptyView()
        // A picture Claude drew for the person, in its place in the conversation.
        case .drawing(let state): DrawingView(state: state)
        case .note(let line, let failed):
            // `who: "note"`: a grey (red when it failed) centred line.
            Text(line).font(.system(size: 12)).foregroundStyle(failed ? Color.csRedText : Color.csSecondary)
                .multilineTextAlignment(.center).frame(maxWidth: .infinity)
        case .bubble where m.who == "you":
            VStack(alignment: .trailing, spacing: 5) {
                // A file from a phone: the picture or the file's name; never the sentence the computer gave Claude.
                if let t = m.bubbleText { mineBubble(Text(t)).help(tip(m)) }
                pictures(m)
                // Files sent from here or a phone with the words, by name.
                if m.via == "phone" { ForEach(Array(m.attachments.enumerated()), id: \.offset) { FileChip(name: $0.element).help(tip(m)) } }
                if let f = m.file {
                    if !f.isImage { FileChip(name: f.name).help(tip(m)) }
                    else if m.images.isEmpty { PictureGone() }
                }
                if queued {
                    // Grey, nothing to click: typed in the window, the window keeps it.
                    Text(L("receipt.queued")).font(.system(size: 12)).foregroundStyle(Color.csSecondary)
                        .multilineTextAlignment(.trailing).fixedSize(horizontal: false, vertical: true)
                }
            }
            .padding(.leading, 50)
            .frame(maxWidth: .infinity, alignment: .trailing)
        case .bubble:
            // Claude's words have no bubble: the whole width, set as they are meant.
            if !m.text.isEmpty { Markdown(text: m.text, tip: tip(m), onRun: run) }
            pictures(m)
        }
    }

    @ViewBuilder private func pictures(_ m: Message) -> some View {
        // Several go on to the next row where they do not fit.
        if !m.images.isEmpty { FlowLayout(spacing: 6, trailing: m.who == "you") { ForEach(m.images, id: \.id) { PictureThumb(image: $0) } } }
    }

    /// The steps between two sentences in one grey line; opened, each step on its own row.
    @ViewBuilder private func fold(id: String, steps: [Timeline.Step]) -> some View {
        let isOpen = open.contains(id)
        let failed = steps.filter(\.error).count
        VStack(alignment: .leading, spacing: 6) {
            Button {
                if isOpen { open.remove(id) } else { open.insert(id) }
            } label: {
                // What failed and the chevron go to the next line together, never "1 / step failed".
                SpaceFlow(space: 8, lineSpacing: 2) {
                    Text(Timeline.summary(steps)).foregroundStyle(Color.csSecondary).multilineTextAlignment(.leading).fixedSize(horizontal: false, vertical: true)
                    HStack(spacing: 6) {
                        if failed > 0 { Text(L("fold.failed %lld", failed)).foregroundStyle(Color.csRedText) }
                        Image(systemName: isOpen ? "chevron.up" : "chevron.down").font(.system(size: 9, weight: .semibold)).foregroundStyle(Color.csFaint)
                    }
                    // As high as the words, the chevron in their middle.
                    .frame(minHeight: 17)
                }
                .font(.system(size: 13))
                .padding(.vertical, 2).frame(maxWidth: .infinity, alignment: .leading).contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            if isOpen {
                VStack(spacing: 0) {
                    ForEach(Array(steps.enumerated()), id: \.offset) { i, s in
                        stepRow(s)
                        if i < steps.count - 1 { Rectangle().fill(Color.csLine).frame(height: 1) }
                    }
                }
                .background(RoundedRectangle(cornerRadius: 14, style: .continuous).fill(Color.csInset))
            }
        }
    }

    private func stepRow(_ s: Timeline.Step) -> some View {
        HStack(alignment: .top, spacing: 8) {
            VStack(alignment: .leading, spacing: s.kind == .run ? 6 : 2) {
                switch s.kind {
                case .run:
                    // The same dark block as the command running.
                    if let p = s.explain?.plain { Text(p).font(.system(size: 13)).foregroundStyle(Color.csText).fixedSize(horizontal: false, vertical: true) }
                    CommandBlock(command: s.command ?? "")
                case .read, .edit:
                    Text(L(s.kind == .read ? "step.read" : "step.edit")).font(.system(size: 12)).foregroundStyle(Color.csSecondary)
                    if let f = s.file { FileName(path: f) }
                case .search:
                    Text(L("step.search")).font(.system(size: 13))
                case .agent, .web:
                    Text(L(s.kind == .agent ? "step.agent" : "step.web")).font(.system(size: 12)).foregroundStyle(Color.csSecondary)
                    if let w = s.what { Text(w).font(.system(size: 13)).fixedSize(horizontal: false, vertical: true).textSelection(.enabled) }
                }
            }
            // A command's block takes the row's whole width.
            .frame(maxWidth: s.kind == .run ? .infinity : nil, alignment: .leading)
            Spacer(minLength: 8)
            Group {
                if s.error { Text(L("step.failed")).foregroundStyle(Color.csRedText) }
                else { Text(s.at.map { Fmt.time.string(from: $0) } ?? "").foregroundStyle(Color.csSecondary) }
            }
            .font(.system(size: 12)).lineLimit(1).fixedSize()
        }
        .padding(.horizontal, 14).padding(.vertical, 8)
    }

    /// A thin line with how the turn ended in the middle.
    private func endLine(_ m: Message) -> some View {
        HStack(spacing: 10) {
            Rectangle().fill(Color.csLine).frame(height: 1)
            Text(Timeline.endLine(m)).font(.system(size: 12)).foregroundStyle(Color.csSecondary).lineLimit(1).fixedSize()
            Rectangle().fill(Color.csLine).frame(height: 1)
        }
        .padding(.vertical, 2)
    }
}

/// The one place that says what it does now, under the conversation (it used to be said three times):
/// the small green wheel and "Working · command · 12 s" with the clock running; under it what that is in plain words, and the
/// command itself in a dark block as in a terminal. Not at work: that it stopped or its
/// window is closed, and what saying something does. Its height does not drop while the turn goes on: a command ending
/// does not pull the page up under the person.
struct NowLines: View {
    let detail: Detail?
    let task: TaskItem
    /// "Still running in the background" page (a page of its own, not a small popover).
    var openBackground: ((String) -> Void)? = nil
    /// Words just sent from here and not taken up yet: drawn as at work from the press.
    var early: EarlyRun? = nil
    /// Fixed over the message box, always two lines (the phone the same): not in the scrolling
    /// conversation, where the commands coming and going made the page grow and shrink.
    var fixed = false
    @State private var full = false
    @State private var all = false
    /// The highest it was this turn.
    @State private var floor: CGFloat = 0

    var body: some View {
        if fixed {
            bar
        } else if early == nil, let r = Self.rest(detail, task: task) {
            VStack(alignment: .leading, spacing: 2) {
                Text(r.title).font(.system(size: 14, weight: .semibold)).foregroundStyle(Color.csBody)
                Text(r.hint).font(.system(size: 14)).foregroundStyle(Color.csSecondary).fixedSize(horizontal: false, vertical: true)
            }
        } else if task.busy || early != nil {
            let rows = Timeline.live(detail, task: task)
            VStack(alignment: .leading, spacing: 8) {
                let canStop = task.behind && !BgText.stoppable(task.background).isEmpty && openBackground != nil
                Button { openBackground?(task.id) } label: {
                    HStack(spacing: 8) {
                        TimelineView(.periodic(from: .now, by: 1)) { tl in
                            // Its own line once at work (the time still from the press); before that the same line from the
                            // press, grey with the wheel still after twenty seconds, saying where it is held up.
                            let real = Self.line(detail, task: task, now: tl.date, from: early?.from)
                            let stuck = real == nil ? early?.stuck(tl.date) : nil
                            HStack(spacing: 8) {
                                if stuck != nil {
                                    Circle().trim(from: 0.08, to: 0.78).stroke(Color.csSecondary, style: StrokeStyle(lineWidth: 1.9, lineCap: .round))
                                        .frame(width: 13, height: 13).frame(width: 16, height: 18).accessibilityHidden(true)
                                } else {
                                    RunWheel(size: 13).frame(width: 16, height: 18)
                                }
                                Text(real ?? stuck.map { L($0) } ?? early.map { L("beat.thinking %@", Dur.clock(max(0, tl.date.timeIntervalSince($0.from)))) } ?? "")
                                    .font(.system(size: 14, weight: stuck == nil ? .semibold : .regular)).foregroundStyle(stuck == nil ? Color.csRunText : Color.csSecondary)
                                    .monospacedDigit().lineLimit(1).frame(height: 18)
                            }
                        }
                        if canStop { Image(systemName: "chevron.right").font(.system(size: 10, weight: .semibold)).foregroundStyle(Color.csSecondary) }
                    }
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .disabled(!canStop)
                ForEach(Array((all ? rows : Array(rows.prefix(2))).enumerated()), id: \.offset) { _, r in
                    VStack(alignment: .leading, spacing: 6) {
                        if let p = r.kind == .agent ? r.what : r.explain?.plain {
                            Text(verbatim: p).font(.system(size: 13)).foregroundStyle(Color.csBody).lineLimit(all ? nil : 2).fixedSize(horizontal: false, vertical: true)
                        }
                        if let c = r.command { CommandBlock(command: c, expanded: $all) }
                    }
                }
                if rows.count > 2 && !all {
                    Button { all = true } label: {
                        Text(L("now.more %lld", rows.count - 2)).font(.system(size: 12, weight: .medium)).foregroundStyle(Color.csSecondary)
                    }
                    .buttonStyle(.plain)
                }
            }
            .frame(maxWidth: .infinity, minHeight: floor, alignment: .topLeading)
            .background(GeometryReader { g in
                Color.clear.onChange(of: g.size.height, initial: true) { _, h in if h > floor + 0.5 { floor = h } }
            })
            .onChange(of: detail?.turnStartedAt) { _, _ in floor = 0 }
            .onChange(of: all) { _, _ in floor = 0 }
        }
    }

    /// Fixed over the message box, so the page does not jump: the first line as
    /// ever, the second what it does this moment in one line (the command running, the latest of several with "N waiting", a
    /// helper's errand; else the command it just ran, faded; else the checklist's step under way; else empty, its place
    /// kept). A click shows it all; work left running opens its own page, as before.
    private var bar: some View {
        let canStop = task.behind && !BgText.stoppable(task.background).isEmpty && openBackground != nil
        // Nothing to show in full (it has not started, nothing ran yet): a click does nothing, no empty pop-up.
        let canOpen = canStop || (Self.line(detail, task: task, now: Date(), from: early?.from) != nil && Self.second(detail, task: task) != nil)
        return Button { if canStop { openBackground?(task.id) } else if canOpen { full = true } } label: {
            TimelineView(.periodic(from: .now, by: 1)) { tl in
                let real = Self.line(detail, task: task, now: tl.date, from: early?.from)
                let stuck = real == nil ? early?.stuck(tl.date) : nil
                // Not taken up yet, under twenty seconds: where it is, at once ("The computer got it, opening a window").
                let sec = real == nil ? (stuck == nil ? early?.step.map { (text: L("earlyNow." + $0), mono: false, faded: false, more: 0) } : nil) : Self.second(detail, task: task)
                VStack(alignment: .leading, spacing: 3) {
                    HStack(spacing: 8) {
                        if stuck != nil {
                            Circle().trim(from: 0.08, to: 0.78).stroke(Color.csSecondary, style: StrokeStyle(lineWidth: 1.9, lineCap: .round))
                                .frame(width: 13, height: 13).frame(width: 16, height: 18).accessibilityHidden(true)
                        } else {
                            RunWheel(size: 13).frame(width: 16, height: 18)
                        }
                        Text(real ?? stuck.map { L($0) } ?? early.map { L("beat.thinking %@", Dur.clock(max(0, tl.date.timeIntervalSince($0.from)))) } ?? "")
                            .font(.system(size: 14, weight: stuck == nil ? .semibold : .regular)).foregroundStyle(stuck == nil ? Color.csRunText : Color.csSecondary)
                            .monospacedDigit().lineLimit(1)
                        Spacer(minLength: 0)
                        if canStop || sec != nil { Image(systemName: "chevron.right").font(.system(size: 10, weight: .semibold)).foregroundStyle(Color.csSecondary) }
                    }
                    .frame(height: 18)
                    // The second line keeps its place whatever is in it.
                    HStack(spacing: 6) {
                        if let sec {
                            Text(verbatim: sec.mono ? "$ " + sec.text : sec.text)
                                .font(sec.mono ? .system(size: 12, design: .monospaced) : .system(size: 12)).lineLimit(1).truncationMode(.tail)
                            if sec.more > 0 { Text(L(sec.mono ? "now.others %lld" : "now.othersHelpers %lld", sec.more)).font(.system(size: 12)).fixedSize() }
                        }
                        Spacer(minLength: 0)
                    }
                    .foregroundStyle(Color.csSecondary).opacity(sec?.faded == true ? 0.55 : 1)
                    .frame(height: 16).padding(.leading, 24)
                }
            }
            .frame(height: 40)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(!canOpen)
        .popover(isPresented: $full, arrowEdge: .top) { NowFull(detail: detail, task: task) }
    }

    /// The second line (the phone's `secondLine`): the command running, a helper's errand, the file or command of
    /// the tool call being written; else what this round did, "This round ran 3 commands, read 2 files"
    /// (was the command it just ran, faded); else the checklist's step under way.
    static func second(_ d: Detail?, task: TaskItem) -> (text: String, mono: Bool, faded: Bool, more: Int)? {
        let one = { (s: String) in s.split(whereSeparator: \.isNewline).map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }.joined(separator: " ") }
        let run = CommandsBlock.running(d, task: task).sorted { ($0.at ?? .distantPast) < ($1.at ?? .distantPast) }
        if let r = run.last { return (one(r.command), true, false, run.count - 1) }
        let helpers = (d?.steps ?? []).filter { $0.kind == "agent" && $0.doneAt == nil }.sorted { ($0.at ?? .distantPast) < ($1.at ?? .distantPast) }
        if let h = helpers.last { return (one(h.what ?? ""), false, false, helpers.count - 1) }
        if let l = d?.live, l.phase == "tool", let w = l.what, !one(w).isEmpty { return (one(w), false, false, 0) }
        let done = roundSteps(d)
        if !done.isEmpty { return (L("now.sum %@", Timeline.summary(done)), false, false, 0) }
        if let st = task.checklist?.items.first(where: { $0.status == "in_progress" }), !st.text.isEmpty { return (one(st.text), false, false, 0) }
        return nil
    }

    /// What this round did, to count for "This round ran 3 commands, read 2 files": its commands and other steps; none when when it
    /// began is not known.
    static func roundSteps(_ d: Detail?) -> [Timeline.Step] {
        guard let d, let from = d.turnStartedAt else { return [] }
        let runs = d.commands.filter { ($0.at ?? .distantPast) >= from }.map { Timeline.Step(kind: .run, at: $0.at, command: $0.command) }
        let rest = d.steps.filter { ($0.at ?? .distantPast) >= from }.compactMap { s -> Timeline.Step? in
            guard let k = Timeline.Kind(rawValue: s.kind), k != .run else { return nil }
            return Timeline.Step(kind: k, at: s.at, file: s.file, what: s.what)
        }
        return runs + rest
    }

    /// The tool call being written, as one plain verb ("Working · editing a file · 3 s"); the phone's `toolKey`.
    static func toolKey(_ tool: String?) -> String {
        let n = tool ?? ""
        if n == "Bash" { return "tool.run" }
        if ["Edit", "Write", "MultiEdit", "NotebookEdit"].contains(n) { return "tool.edit" }
        if n == "Read" { return "tool.read" }
        if n == "Grep" || n == "Glob" { return "tool.search" }
        if n == "Agent" || n == "Task" { return "tool.agent" }
        if n == "WebSearch" || n == "WebFetch" { return "tool.web" }
        if n == "AskUserQuestion" || n.hasSuffix("__ask") || n.hasSuffix("__wrap_up") { return "tool.ask" }
        return "tool.other"
    }

    /// Not going on by itself: stopped, or its window closed.
    static func rest(_ d: Detail?, task: TaskItem) -> (title: String, hint: String)? {
        switch task.window {
        case "stopped": (L("now.stopped"), L("now.stoppedHint %@", d?.stoppedAt.map { Fmt.time.string(from: $0) } ?? "—"))
        // Its window closed or put away: no "window not open" in the conversation (the box below still sends,
        // and what is sent wakes it, so the block only took room). The phone the same.
        default: nil
        }
    }

    /// `from`: when words just sent from here were sent; "Working" counts from then, not from
    /// when the window took them or its turn began, so the time does not jump back as the task's own line takes over.
    static func line(_ d: Detail?, task: TaskItem, now: Date, from: Date? = nil) -> String? {
        // Not going on by itself (stopped), or its window closed or put away: nothing is at work there now.
        guard task.busy, rest(d, task: task) == nil, task.window != "closed", task.window != "collapsed" else { return nil }
        // The turn ended, work it left running goes on: which.
        if task.behind { return Fmt.flat(BgText.line(task.background)) }
        let running = CommandsBlock.running(d, task: task)
        if !running.isEmpty {
            let t = Dur.clock(now.timeIntervalSince(running.compactMap(\.at).min() ?? now))
            // "Working · command · 12 s": keep the official wording, and the "·" in the name, the same line as on the card and on the phone
            return running.count > 1 ? L("beat.runN %lld %@", running.count, t) : L("beat.runShort %@", t)
        }
        let helpers = d?.steps.filter { $0.kind == "agent" && $0.doneAt == nil } ?? []
        if !helpers.isEmpty {
            return Fmt.flat(L("beat.helpers %lld %@", helpers.count, Dur.clock(now.timeIntervalSince(helpers.compactMap(\.at).min() ?? now))))
        }
        // Inside one request: writing its answer, or a tool call, counted from that moment.
        if let l = d?.live, l.phase == "writing" || l.phase == "tool" {
            let t = Dur.clock(now.timeIntervalSince(l.since ?? now))
            if l.phase == "writing" { return L("beat.writing %@", t) }
            let k = toolKey(l.tool)
            return k == "tool.run" ? L("beat.runShort %@", t) : L("beat.tool %@ %@", L(k), t)
        }
        let last = from.map { f in ([f] + [d?.commands.last?.at, d?.steps.last?.at].compactMap { $0 }).max() ?? f }
            ?? [d?.messages.last?.at, d?.commands.last?.at, d?.steps.last?.at, d?.turnStartedAt].compactMap { $0 }.max()
        // "Thinking" when the computer says so (a newer core); an older one cannot tell thinking from writing: "Working" alone.
        return L(d?.live?.phase == "thinking" ? "beat.thinkingLive %@" : "beat.thinking %@", Dur.clock(now.timeIntervalSince(last ?? now)))
    }
}

/// Under words sent from here, how far they got: on the way, the wheel and "Sending…";
/// slow, "Still sending…" (not red); waiting in the window while it is at work, grey "It’ll read this once it finishes what it’s on" and on the last
/// sentence "· Send now"; not through, red with "Send again". Only this line follows the clock.
struct ReceiptLine: View {
    let line: Outbox.Line
    let outcome: String?
    let busy: Bool
    /// The window closed or put away: "It’ll read this when the window is back", nothing to click.
    var away = false
    /// "Send now" (was "Stop and say first"): what it is on is stopped and these words go in now. Only on the
    /// last sentence that waits; nil on the others, on a file, and while the window is away.
    var sendNow: (() -> Void)? = nil
    /// See [`TimelineBlock`] `quiet`.
    var quiet = false
    /// What a command printed when it ran but its result did not go to Claude (`ran_not_handed`).
    var output: String? = nil
    let again: () -> Void
    @State private var stopAsked = false
    @State private var outputAll = false

    /// Why a command did not run, the phone's `task.run.*`.
    static func notRun(_ key: String) -> String {
        switch key {
        case "window_closed": L("task.run.window_closed")
        case "window_stopped": L("task.run.window_stopped")
        case "refused_person": L("task.run.refused_person")
        case "refused_no_answer": L("task.run.refused_no_answer")
        case "refused_rule": L("task.run.refused_rule")
        case "stopped": L("task.run.stopped")
        default: L("task.run.failed")
        }
    }

    var body: some View {
        TimelineView(.periodic(from: .now, by: 1)) { tl in
            let r = Receipt.of(line, outcome: outcome, busy: busy, now: tl.date)
            Group {
                switch r {
                case .sending where quiet, .queued where quiet && !stopAsked: EmptyView()
                case .sending, .slow:
                    HStack(spacing: 6) {
                        Spinner(size: .mini)
                        Text(L(r == .sending ? "composer.sending" : "send.slow")).foregroundStyle(Color.csSecondary)
                    }
                case .queued where stopAsked:
                    // Clicked: the line says at once what was done, no wheel, nothing to confirm.
                    Text(L("receipt.sendNowAsked")).foregroundStyle(Color.csSecondary).multilineTextAlignment(.trailing).fixedSize(horizontal: false, vertical: true)
                case .queued:
                    // Grey; only "Send now" in the accent colour, words to click, not a button (no glass, no fill).
                    HStack(spacing: 4) {
                        Text(L(away ? "receipt.pcGotAway" : "receipt.pcGot")).foregroundStyle(Color.csSecondary).multilineTextAlignment(.trailing).fixedSize(horizontal: false, vertical: true)
                        if let sendNow, !away, line.file == nil {
                            Text(verbatim: "·").foregroundStyle(Color.csSecondary)
                            Button(L("receipt.sendNow")) { stopAsked = true; sendNow() }.buttonStyle(.plain).fontWeight(.semibold).foregroundStyle(Color.csOrangeText).fixedSize()
                        }
                    }
                case .stopped:
                    HStack(spacing: 8) {
                        Text(L("receipt.stopped")).foregroundStyle(Color.csSecondary)
                        Button(L("composer.again"), action: again).buttonStyle(.plain).fontWeight(.bold).foregroundStyle(Color.csOrangeText)
                    }
                case .unsent:
                    HStack(spacing: 8) {
                        Text(line.badFile.map { L("composer.fileFail %@", $0) } ?? L("composer.unsent")).fontWeight(.semibold).foregroundStyle(Color.csRedText)
                            .multilineTextAlignment(.trailing).fixedSize(horizontal: false, vertical: true)
                        Button(L("composer.again"), action: again).buttonStyle(.plain).fontWeight(.bold).foregroundStyle(Color.csOrangeText)
                    }
                case .none: EmptyView()
                case .running:
                    Text(L("detail.runTaken")).foregroundStyle(Color.csSecondary).multilineTextAlignment(.trailing).fixedSize(horizontal: false, vertical: true)
                case .ran, .ranAsked:
                    HStack(spacing: 4) {
                        Image(systemName: "checkmark").font(.system(size: 10, weight: .bold))
                        Text(L(r == .ranAsked ? "detail.runAsked" : "detail.runDone")).fontWeight(.semibold)
                    }
                    .foregroundStyle(Color.csRunText)
                case .ranNotHanded:
                    VStack(alignment: .trailing, spacing: 6) {
                        Text(L("task.run.ran_not_handed")).fontWeight(.semibold).foregroundStyle(Color.csRedText)
                            .multilineTextAlignment(.trailing).fixedSize(horizontal: false, vertical: true)
                        RunOutput(text: output ?? "", all: $outputAll)
                    }
                case .notRun(let key, let canAgain):
                    HStack(spacing: 8) {
                        Text(Self.notRun(key)).fontWeight(.semibold).foregroundStyle(key == "window_closed" || key == "stopped" ? Color.csSecondary : Color.csRedText)
                            .multilineTextAlignment(.trailing).fixedSize(horizontal: false, vertical: true)
                        if canAgain { Button(L("composer.again"), action: again).buttonStyle(.plain).fontWeight(.bold).foregroundStyle(Color.csOrangeText) }
                    }
                }
            }
            .font(.system(size: 12))
            .transition(.opacity)
            .animation(Motion.move, value: r)
        }
    }
}

/// What a command printed (it ran, but its result did not go to Claude): grey, as the computer printed it,
/// six lines until clicked open; "It printed nothing" when nothing.
private struct RunOutput: View {
    let text: String
    @Binding var all: Bool
    private static let shown = 6
    var body: some View {
        let t = text.trimmingCharacters(in: .whitespacesAndNewlines)
        if t.isEmpty {
            Text(L("detail.runNoOutput")).foregroundStyle(Color.csSecondary)
        } else {
            let long = t.split(separator: "\n", omittingEmptySubsequences: false).count > Self.shown
            VStack(alignment: .leading, spacing: 4) {
                Text(L("detail.runOutput")).foregroundStyle(Color.csSecondary)
                Text(verbatim: t).font(.system(size: 11.5, design: .monospaced)).foregroundStyle(Color.csBody)
                    .lineLimit(all ? nil : Self.shown).textSelection(.enabled).fixedSize(horizontal: false, vertical: true)
                if long {
                    Button(L(all ? "merge.less" : "merge.more")) { all.toggle() }.buttonStyle(.plain).fontWeight(.semibold).foregroundStyle(Color.csOrangeText)
                }
            }
            .padding(.horizontal, 11).padding(.vertical, 8)
            .frame(maxWidth: 420, alignment: .leading)
            .background(RoundedRectangle(cornerRadius: 10, style: .continuous).fill(Color.csInset))
        }
    }
}

/// A file sent along, by its name (not a picture).
struct FileChip: View {
    let name: String
    var body: some View {
        HStack(spacing: 6) {
            Image(systemName: "doc").font(.system(size: 12)).foregroundStyle(Color.csSecondary)
            Text(verbatim: name).font(.system(size: 13, weight: .semibold)).foregroundStyle(Color.csText).lineLimit(1).truncationMode(.middle)
        }
        .padding(.horizontal, 12).frame(height: 34)
        .background(RoundedRectangle(cornerRadius: 12, style: .continuous).fill(Color.csMine))
        .frame(maxWidth: 300, alignment: .trailing)
        .accessibilityElement(children: .combine)
    }
}

/// A picture on its way from this Mac, as [`PictureThumb`] shows it once it is in the conversation.
struct LocalThumb: View {
    let url: URL
    var body: some View {
        if let i = NSImage(contentsOf: url) {
            let z = PictureThumb.size(i)
            Image(nsImage: i).resizable().frame(width: z.width, height: z.height)
                .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
                .overlay(RoundedRectangle(cornerRadius: 10, style: .continuous).stroke(Color.csLine, lineWidth: 0.5))
                .accessibilityLabel(url.lastPathComponent)
        } else {
            FileChip(name: url.lastPathComponent)
        }
    }
}

/// A picture from a phone the computer did not keep.
struct PictureGone: View {
    var body: some View {
        VStack(spacing: 4) {
            Image(systemName: "photo").font(.system(size: 18)).foregroundStyle(Color.csSecondary)
            Text(L("detail.pictureMissing")).font(.system(size: 12)).foregroundStyle(Color.csSecondary).multilineTextAlignment(.center).lineLimit(2)
        }
        .padding(10).frame(width: 150, height: 96)
        .background(RoundedRectangle(cornerRadius: 10, style: .continuous).fill(Color.csInset))
    }
}

/// A command as a terminal shows it: dark ground, light type in a fixed width, "$" in front, its parts coloured; two lines, a click shows all.
/// `lines`: how many show folded ("Still running in the background" page: three).
struct CommandBlock: View {
    let command: String
    var lines: Int = 2
    /// Opened together with others (the commands running now); else on its own.
    var expanded: Binding<Bool>? = nil
    @State private var own = false

    /// Spelled out: the page of "Still running in the background" (another file) uses it too, and `own` being private would keep the
    /// memberwise one to this file.
    init(command: String, lines: Int = 2, expanded: Binding<Bool>? = nil) {
        self.command = command
        self.lines = lines
        self.expanded = expanded
    }

    private var open: Bool { expanded?.wrappedValue ?? own }
    /// More than the lines shown, at least in a narrow column.
    private var long: Bool { command.contains("\n") || command.count > 35 * lines }

    var body: some View {
        Text(ShellColor.attributed(command))
            .font(.system(size: 12.5, design: .monospaced)).lineSpacing(2)
            .lineLimit(open ? nil : lines).truncationMode(.tail)
            .fixedSize(horizontal: false, vertical: true)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.horizontal, 12).padding(.vertical, 9)
            .background(RoundedRectangle(cornerRadius: 12, style: .continuous).fill(Color.csTermBg))
            .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).strokeBorder(Color.csTermEdge, lineWidth: 1))
            .contentShape(Rectangle())
            .onTapGesture { guard long || open else { return }; withAnimation(Motion.move) { if let e = expanded { e.wrappedValue.toggle() } else { own.toggle() } } }
            // Right-click "Copy command": the whole command, not only the lines shown (the one place of the
            // conversation whose words could not be copied; a click is taken by opening it, so it is not selected by dragging).
            .contextMenu {
                Button(L("card.copyCommand")) {
                    NSPasteboard.general.clearContents()
                    NSPasteboard.general.setString(command, forType: .string)
                }
            }
            .help(long ? L(open ? "cmd.fold" : "cmd.all") : "")
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(command)
            .accessibilityAddTraits(long ? .isButton : [])
    }
}

/// A shell command's parts, for the colours of its block: the program, its options, what is in quotes, the pipes and
/// "&&"";", paths; the rest as it is.
enum ShellColor {
    enum Kind: Equatable { case plain, space, program, flag, string, op, path }
    struct Token: Equatable {
        var text: String
        var kind: Kind
        init(_ text: String, _ kind: Kind) { self.text = text; self.kind = kind }
    }

    /// After these the next word is a program too ("sudo rm", "xargs ls").
    private static let leading: Set<String> = ["sudo", "env", "xargs", "time", "nohup", "exec", "command", "nice", "then", "do", "else", "if", "while", "until"]
    /// The next word is a program.
    private static let chain: Set<String> = ["&&", "||", "|", "|&", ";", "&", "$(", "(", "`", ";;"]
    private static let ops = ["2>&1", "&&", "||", "|&", ">>", "2>", "&>", ";;", "$(", "|", ";", "&", ">", "<", "(", ")", "`"]

    static func tokens(_ cmd: String) -> [Token] {
        let c = Array(cmd)
        var out: [Token] = []
        var i = 0
        var program = true
        func at(_ s: String, _ j: Int) -> Bool {
            let a = Array(s)
            return j + a.count <= c.count && Array(c[j..<(j + a.count)]) == a
        }
        while i < c.count {
            let ch = c[i]
            if ch == " " || ch == "\t" {
                var j = i
                while j < c.count, c[j] == " " || c[j] == "\t" { j += 1 }
                out.append(Token(String(c[i..<j]), .space))
                i = j
                continue
            }
            if ch == "\n" {
                out.append(Token("\n", .space))
                program = true
                i += 1
                continue
            }
            if let op = ops.first(where: { at($0, i) }), !(op == "2>" || op == "2>&1") || out.last.map({ $0.kind == .space || $0.kind == .op }) ?? true {
                out.append(Token(op, .op))
                if chain.contains(op) { program = true }
                i += op.count
                continue
            }
            // A word: quoted parts in it are strings, the rest takes the word's kind.
            var parts: [(String, Bool)] = []
            var cur = ""
            var j = i
            while j < c.count {
                let x = c[j]
                if x == " " || x == "\t" || x == "\n" { break }
                if "|;&<>()`".contains(x) || (x == "$" && j + 1 < c.count && c[j + 1] == "(") { break }
                if x == "\\" {
                    cur.append(x)
                    if j + 1 < c.count { cur.append(c[j + 1]) }
                    j += 2
                    continue
                }
                if x == "'" || x == "\"" {
                    if !cur.isEmpty { parts.append((cur, false)); cur = "" }
                    var k = j + 1
                    while k < c.count, c[k] != x {
                        if x == "\"" && c[k] == "\\" { k += 1 }
                        k += 1
                    }
                    let end = min(k + 1, c.count)
                    parts.append((String(c[j..<end]), true))
                    j = end
                    continue
                }
                cur.append(x)
                j += 1
            }
            if !cur.isEmpty { parts.append((cur, false)) }
            let bare = parts.filter { !$0.1 }.map(\.0).joined()
            let first = parts.first.map { $0.1 ? "" : $0.0 } ?? ""
            let assign = first.contains("=") && first.first.map { $0.isLetter || $0 == "_" } == true && !first.hasPrefix("-")
            let kind: Kind
            if program && !assign && !bare.isEmpty && parts.first?.1 == false {
                kind = .program
                program = leading.contains(bare)
            } else if first.hasPrefix("-") {
                kind = .flag
                program = false
            } else if bare.contains("/") || bare.hasPrefix("~") {
                kind = .path
                program = program && assign
            } else {
                kind = .plain
                if !assign { program = false }
            }
            for (t, q) in parts { out.append(Token(t, q ? .string : kind)) }
            i = max(j, i + 1)
        }
        return out
    }

    static func color(_ k: Kind) -> Color {
        switch k {
        case .plain, .space: .csTermText
        case .program: .csTermProgram
        case .flag: .csTermFlag
        case .string: .csTermString
        case .op: .csTermOp
        case .path: .csTermPath
        }
    }

    /// "$ " dim, then the parts in their colours.
    static func attributed(_ cmd: String) -> AttributedString {
        var a = AttributedString("$ ")
        a.foregroundColor = Color.csTermPrompt
        for t in tokens(cmd) {
            var p = AttributedString(t.text)
            p.foregroundColor = color(t.kind)
            if t.kind == .program || t.kind == .op { p.inlinePresentationIntent = .stronglyEmphasized }
            a += p
        }
        return a
    }
}

extension Message {
    /// The words in your bubble: none for a file from a phone
    /// (its text is the sentence the computer gave Claude), nor for nothing said.
    var bubbleText: String? { file == nil && !text.isEmpty ? shownText : nil }

    /// What the bubble says: the person's words, and for a button of ours that Claude is told in English
    /// (the core's `APP_BUTTONS`, a merge card's `say`) the button's own words (what the card shows;
    /// the English sent to Claude). Only what CouchShip said for them; what they typed stays as typed.
    var shownText: String {
        guard who == "you", via == "phone" else { return text }
        switch text {
        case "Go ahead and commit these changes.": return L("closing.app.commit")
        case "Go ahead and open a pull request for this branch.": return L("closing.app.create_pr")
        case "Go ahead and merge this branch into the main branch.": return L("closing.app.merge %@", "main")
        default: break
        }
        // The "Do it in this window" / "Not needed" taps on a "suggest a new task" card (core engine_proposal.rs proposal_say; same set as the phone's ownText.ts)
        if let h = text.firstMatch(of: #/^From (?:their phone|this Mac|their phone or Mac) \(CouchShip\), the user picked "Do it here" for the new task you offered, "([\s\S]*?)": /#) {
            return L("proposal.saidHere %@", String(h.1))
        }
        if let d = text.firstMatch(of: #/^From (?:their phone|this Mac|their phone or Mac) \(CouchShip\), the user said the new task you offered, "([\s\S]*?)", is not needed/#) {
            return L("proposal.saidDrop %@", String(d.1))
        }
        guard let m = text.wholeMatch(of: /Merge \S+ into (\S+)\./) else { return text }
        return L("closing.app.merge %@", String(m.1))
    }
}

/// The last turn's checklist, all done: one line where it was done, "Checklist · all 3 steps done", the
/// card on a click; as the folded commands' line.
struct DoneList: View {
    let list: ChecklistInfo
    @State private var open = false

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Button {
                withAnimation(Motion.move) { open.toggle() }
            } label: {
                HStack(spacing: 5) {
                    Text(L("steps.doneLine %lld", list.items.count)).font(.system(size: 13)).foregroundStyle(Color.csSecondary)
                    Image(systemName: open ? "chevron.up" : "chevron.down").font(.system(size: 9, weight: .semibold)).foregroundStyle(Color.csSecondary)
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityValue(open ? L("cmd.fold") : L("cmd.all"))
            if open { StepsCard(list: list, live: false, whereLine: nil, openDiff: nil).transition(.opacity) }
        }
    }
}

/// "Send now" under words that wait in the window: several sent one after another each say they wait,
/// only the last sentence carries it (a stop hands all of them in). A file or a picture has none; a command is not words.
/// Whether that line waits at all is its receipt's to say (`Receipt.queued`): on its way, nothing to click anywhere.
enum SendNow {
    static func line(_ unsent: [Outbox.Line]) -> UUID? {
        unsent.last { $0.file == nil && $0.run == nil }?.id
    }
}

/// What it does now, in full: every command running, coloured, and every helper's errand; with
/// none, the command it just ran or the checklist's step under way.
private struct NowFull: View {
    let detail: Detail?
    let task: TaskItem

    var body: some View {
        let run = CommandsBlock.running(detail, task: task)
        let helpers = (detail?.steps ?? []).filter { $0.kind == "agent" && $0.doneAt == nil }
        ScrollView {
            VStack(alignment: .leading, spacing: 10) {
                Text(L("now.sheetTitle")).font(.system(size: 14, weight: .semibold))
                ForEach(Array(run.enumerated()), id: \.offset) { _, r in
                    // The command in plain words over it, as in the conversation before.
                    VStack(alignment: .leading, spacing: 6) {
                        if let p = r.explain?.plain {
                            Text(verbatim: p).font(.system(size: 13)).foregroundStyle(Color.csBody).fixedSize(horizontal: false, vertical: true)
                        }
                        CommandBlock(command: r.command, lines: 40)
                    }
                }
                ForEach(Array(helpers.enumerated()), id: \.offset) { _, h in
                    VStack(alignment: .leading, spacing: 2) {
                        Text(L("now.agentLabel")).font(.system(size: 12)).foregroundStyle(Color.csSecondary)
                        Text(verbatim: h.what ?? "").font(.system(size: 13)).fixedSize(horizontal: false, vertical: true)
                    }
                }
                if run.isEmpty, helpers.isEmpty, let s = NowLines.second(detail, task: task) {
                    Text(L(s.mono ? "now.justRan" : "now.step")).font(.system(size: 12)).foregroundStyle(Color.csSecondary)
                    if s.mono, let c = detail?.commands.last {
                        if let p = c.explain?.plain {
                            Text(verbatim: p).font(.system(size: 13)).foregroundStyle(Color.csBody).fixedSize(horizontal: false, vertical: true)
                        }
                        CommandBlock(command: c.command, lines: 40)
                    } else { Text(verbatim: s.text).font(.system(size: 13)).fixedSize(horizontal: false, vertical: true) }
                }
            }
            .padding(16)
            .frame(width: 420, alignment: .leading)
        }
        .frame(maxHeight: 420)
    }
}

/// "Copy", "Share" under a turn that is done (as on the phone and in the Claude app): two small
/// grey symbols, not in the way of the words. Copy puts the whole turn on the pasteboard and is a tick for a second;
/// Share opens the system's share menu with the same words. Dragging over the words to select them stays as it is.
struct ReplyActions: View {
    let text: String
    @State private var done = false
    var body: some View {
        HStack(spacing: 2) {
            Button {
                NSPasteboard.general.clearContents()
                NSPasteboard.general.setString(text, forType: .string)
                done = true
                Task { try? await Task.sleep(for: .seconds(1)); done = false }
            } label: {
                Image(systemName: done ? "checkmark" : "doc.on.doc").frame(width: 26, height: 24).contentShape(Rectangle())
            }
            .help(L(done ? "reply.copied" : "reply.copy"))
            .accessibilityLabel(L(done ? "reply.copied" : "reply.copy"))
            ShareLink(item: text) {
                Image(systemName: "square.and.arrow.up").frame(width: 26, height: 24).contentShape(Rectangle())
            }
            .help(L("reply.share"))
            .accessibilityLabel(L("reply.share"))
        }
        .buttonStyle(.plain)
        .font(.system(size: 12.5))
        .foregroundStyle(Color.csSecondary)
        .padding(.leading, -6)
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}
