import AppKit
import SwiftUI

// What every thing in the lists is made of, the main window and the mini window alike
// (on the phone `HomeRows.tsx`): which project and when it was started, what it is,
// how it stands now. No icon in front, no 「›」 behind, no 「·」 between words, nobody told how long they let
// something wait.

/// The first two lines of a thing, and a third one: the project in small grey type with something on its
/// right (when it was started), the task's name. A name in a list (14 and smaller) is not bold, as on the phone's
/// “Tasks, last 7 days”; an opened card's and a page's head (15 and up) stay bold. No project line when the project is unknown or the
/// same as the name (written once, as in a notification).
struct ItemHead<Trailing: View>: View {
    let project: String?
    let title: String
    var titleSize: CGFloat = 13
    var titleLines: Int = 2
    var line: Text?
    var lineLines: Int = 2
    /// The status dot, drawn at the very front of the third line in colour `lineTint` (the same as the first words of that line)
    var lineDot: TaskDot? = nil
    var lineTint: Color = .csBody
    let trailing: Trailing

    init(project: String?, title: String, titleSize: CGFloat = 13, titleLines: Int = 2,
         line: Text? = nil, lineLines: Int = 2, lineDot: TaskDot? = nil, lineTint: Color = .csBody, @ViewBuilder trailing: () -> Trailing) {
        self.project = project
        self.title = title
        self.titleSize = titleSize
        self.titleLines = titleLines
        self.line = line
        self.lineLines = lineLines
        self.lineDot = lineDot
        self.lineTint = lineTint
        self.trailing = trailing()
    }

    var body: some View {
        HeadLayout {
            if let p = ItemHeadText.projectLine(project, title: title) {
                ProjectName(name: p, full: project).layoutValue(key: HeadLayout.Need.self, value: p)
            }
            Text(Fmt.noOrphan(title)).font(.system(size: titleSize, weight: titleSize > 14 ? .semibold : .regular)).foregroundStyle(Color.csText)
                .lineLimit(titleLines).fixedSize(horizontal: false, vertical: true)
            if let line {
                StatusLed(dot: lineDot, tint: lineTint) {
                    line.font(.system(size: 13)).foregroundStyle(Color.csBody)
                        .lineLimit(lineLines).fixedSize(horizontal: false, vertical: true)
                }
            }
            HStack(alignment: .top, spacing: 8) { trailing }
                .layoutValue(key: HeadLayout.Trailing.self, value: true)
        }
    }
}

/// 「PocketPane」, the whole folder's name 「261105-PocketPane」 when the pointer rests on it. Grey and not bold, the
/// size of the third line (as the phone's “Tasks, last 7 days”; it was dark grey and bold).
private struct ProjectName: View {
    let name: String
    let full: String?
    var mark = ""
    var body: some View {
        Highlighted(text: name, query: mark).font(.system(size: 13)).foregroundStyle(Color.csSecondary)
            .lineLimit(1).truncationMode(.tail)
            .help(full.flatMap { $0 == name ? nil : $0 } ?? "")
    }
}

/// The head's lines from the top, what sits on the right in the top right corner: only the lines
/// beside it give way, the ones under it have the whole width (2026-12-03: 「attend depuis 3 min ·
/// Demande nº 8」 left a French task's name 10 points). Where the first line and it do not fit side
/// by side, it goes under the last line.
struct HeadLayout: Layout {
    struct Trailing: LayoutValueKey { static let defaultValue = false }
    /// The project's words, for how much room the first line asks for.
    struct Need: LayoutValueKey { static let defaultValue: String? = nil }
    var spacing: CGFloat = 2
    var gap: CGFloat = 8

    private struct Plan { var frames: [CGRect]; var size: CGSize }

    private func plan(_ width: CGFloat?, _ subviews: Subviews) -> Plan {
        let side = subviews.firstIndex { $0[Trailing.self] }
        let t = side.map { subviews[$0].sizeThatFits(.unspecified) } ?? .zero
        let rows = subviews.indices.filter { $0 != side }
        let lead = t.width > 0 ? t.width + gap : 0
        let ideal = rows.map { subviews[$0].sizeThatFits(.unspecified).width }.max() ?? 0
        let w = width.map { $0.isFinite ? $0 : ideal + lead } ?? (ideal + lead)
        // Beside it only with room for the project (up to 90 points of it), or a third of the
        // width where the name is the first line.
        var beside = true
        if let first = rows.first, t.width > 40 {
            let words = subviews[first][Need.self]
            let need = words.map { min(90, ($0 as NSString).size(withAttributes: [.font: NSFont.systemFont(ofSize: 12, weight: .semibold)]).width + 1) }
                ?? min(w / 3, subviews[first].sizeThatFits(.unspecified).width)
            beside = w - lead >= need
        }
        var frames = [CGRect](repeating: .zero, count: subviews.count)
        var y: CGFloat = 0
        for (n, i) in rows.enumerated() {
            if n > 0 { y += spacing }
            let room = max(0, beside && y < t.height - 1 ? w - lead : w)
            let h = subviews[i].sizeThatFits(ProposedViewSize(width: room, height: nil)).height
            frames[i] = CGRect(x: 0, y: y, width: room, height: h)
            y += h
        }
        if let side {
            if beside {
                frames[side] = CGRect(x: w - t.width, y: 0, width: t.width, height: t.height)
                y = max(y, t.height)
            } else {
                let h = subviews[side].sizeThatFits(ProposedViewSize(width: w, height: nil)).height
                frames[side] = CGRect(x: 0, y: y + spacing, width: min(w, t.width), height: h)
                y += spacing + h
            }
        }
        return Plan(frames: frames, size: CGSize(width: w, height: y))
    }

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        plan(proposal.width, subviews).size
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        for (v, f) in zip(subviews, plan(bounds.width, subviews).frames) {
            v.place(at: CGPoint(x: bounds.minX + f.minX, y: bounds.minY + f.minY), proposal: ProposedViewSize(f.size))
        }
    }
}

extension ItemHead where Trailing == EmptyView {
    init(project: String?, title: String, titleSize: CGFloat = 13, titleLines: Int = 2,
         line: Text? = nil, lineLines: Int = 2) {
        self.init(project: project, title: title, titleSize: titleSize, titleLines: titleLines,
                  line: line, lineLines: lineLines) { EmptyView() }
    }
}

enum ItemHeadText {
    /// 「PocketPane」; nil when there is no project or it says the same as the name.
    static func projectLine(_ project: String?, title: String) -> String? {
        let p = Fmt.project(project)
        return p.isEmpty || p == title || project == title ? nil : p
    }
}

extension TaskItem {
    /// The project line for this task.
    var projectLine: String? { ItemHeadText.projectLine(project, title: title) }
}

/// When a thing was started, at its top right: “14:20”, “yesterday”, “Dec 1” (`Fmt.corner`).
struct StartedText: View {
    let at: String
    var body: some View {
        Text(at).font(.system(size: 12)).monospacedDigit().foregroundStyle(Color.csSecondary).lineLimit(1).fixedSize()
    }
}

/// A pinned task: a faint small pin at the top right of the card, left of the time. Every list has it (by status, search,
/// and Home shows which is pinned); no other decoration is added.
struct PinGlyph: View {
    var body: some View {
        Image(systemName: "pin.fill").font(.system(size: 9.5)).foregroundStyle(Color.csFaint).accessibilityLabel(L("tasks.pinned"))
    }
}

/// How a thing stands, its third line: a few words that matter (`tag`: what it waits for, which kind it is, where
/// it got to) and the rest in grey after them.
struct StateLine: Equatable {
    /// `fresh`: “Unread” in blue, as its dot.
    enum Tone: Equatable { case plain, wait, quiet, run, fresh }
    var tag: String? = nil
    var tone: Tone = .plain
    var text: String? = nil

    var styled: Text {
        let t = Text(tag ?? "")
        let head = switch tone {
        case .plain: t.fontWeight(text == nil ? .regular : .medium).foregroundStyle(Color.csBody)
        case .wait: t.fontWeight(.semibold).foregroundStyle(Color.csOrangeText)
        case .quiet: t.fontWeight(.semibold).foregroundStyle(Color.csRedText)
        case .run: t.fontWeight(.semibold).foregroundStyle(Color.csRunText)
        case .fresh: t.fontWeight(.semibold).foregroundStyle(Color.csBlueText)
        }
        guard let text else { return head }
        guard tag != nil else { return Text(text).foregroundStyle(Color.csBody) }
        // After green words it is what is being done: as dark as any third line.
        return Text("\(head)\(Text(verbatim: "  " + text).foregroundStyle(tone == .run ? Color.csBody : Color.csSecondary))")
    }
    /// The colour of the first words of this line: the status dot follows it.
    var lead: Color {
        guard tag != nil else { return .csBody }
        return switch tone {
        case .plain: .csBody
        case .wait: .csOrangeText
        case .quiet: .csRedText
        case .run: .csRunText
        case .fresh: .csBlueText
        }
    }
    /// For VoiceOver and the tests.
    var words: String { [tag, text].compactMap { $0 }.joined(separator: "  ") }
    /// Nothing to say: no line at all.
    var isEmpty: Bool { tag == nil && text == nil }
}

/// The status dot in front of the status line: right against the words, in their colour, its centre on the centre of the first line of text;
/// `dot` is nil or `.off` (Done, Closed, Stopped): only words, no gap in front.
struct StatusLed<Content: View>: View {
    let dot: TaskDot?
    let tint: Color
    let content: Content
    init(dot: TaskDot?, tint: Color, @ViewBuilder content: () -> Content) {
        self.dot = dot
        self.tint = tint
        self.content = content()
    }
    var body: some View {
        if let dot, dot != .off {
            HStack(alignment: .firstTextBaseline, spacing: 6) {
                // the centre of 13 pt text is about 4.5 pt above the baseline: the dot's centre sits there
                TaskDotView(dot: dot, tint: tint).alignmentGuide(.firstTextBaseline) { $0.height / 2 + 4.5 }
                content
            }
        } else {
            content
        }
    }
}

/// What a task at work does this moment, on a line of its own under its step's words:
/// “Working” or “Working · command” in green, no time. A green dot that pulses in front (`StatusLed`; it used to be
/// grey at the top right of the card): the only moving thing on a card.
struct BeatLine: View {
    let words: String
    var body: some View {
        Text(words).font(.system(size: 13, weight: .medium)).foregroundStyle(Color.csRunText).lineLimit(1)
    }
}

/// One thing as one card of the lists, read from the top like a notification. The small button (Merge, Start) stands
/// beside the first two lines, the third has the whole width. With the pointer on it, “Ignore” stands where the time is: no width is taken from the words.
struct ListRow<Action: View>: View {
    let project: String?
    var time: String? = nil
    /// The status dot: drawn at the very front of the status line, in the words' colour (with a “Working” line it goes in front of that, otherwise in front of the third line);
    /// `.off` and nil draw nothing and leave no gap (it used to sit right of the time at the top right and take room even with no dot).
    var dot: TaskDot? = nil
    /// Pinned: a faint small pin left of the time (`PinGlyph`), in every list.
    var pinned = false
    let title: String
    /// Where the words searched for are, when it is neither the name nor the project.
    var hit: String? = nil
    var line: StateLine? = nil
    var lineLines = 1
    /// What it does this moment, a line of its own under the third (Home, “Task”).
    var beat: String? = nil
    /// A running task's ring (the main window).
    var dial: Dial? = nil
    /// The last line on “Task”: the model, what it used and what that costs.
    var cost: CostLine? = nil
    /// The words searched for, marked where they are.
    var mark = ""
    /// “Ignore”: out of the lists, it goes on.
    var hide: (() -> Void)? = nil
    /// A click goes to the person's own terminal: 「↗」 says so under the pointer.
    var away = false
    /// Split off from another task: “Split off from “…”” under the name.
    var from: TaskItem? = nil
    @ViewBuilder var action: () -> Action
    @State private var over = false
    @Environment(\.miniType) private var mini
    /// A button stands beside the first lines, which have less room: the name a line more.
    private var acts: Bool { Action.self != EmptyView.self }

    var body: some View {
        let p = ItemHeadText.projectLine(project, title: title)
        HStack(spacing: 13) {
            if let dial { dial }
            VStack(alignment: .leading, spacing: 3) {
                HStack(spacing: 12) {
                    HeadLayout {
                        if let p { ProjectName(name: p, full: project, mark: mark).layoutValue(key: HeadLayout.Need.self, value: p) }
                        // The task name is not bold, the same as the phone's “Tasks, last 7 days”
                        Highlighted(text: mark.isEmpty ? Fmt.noOrphan(title) : title, query: mark).font(.system(size: mini ? 14 : 15)).foregroundStyle(Color.csText)
                            .lineLimit(acts ? 3 : 2).fixedSize(horizontal: false, vertical: true)
                        // The time, on the centre of the first line, pushed to the card's inner edge, on the same vertical line as the amount on the bottom row
                        // (no room is left for the dot on the right). With no project line (inside a project) the time stays at the end of the third line.
                        HStack(spacing: 6) {
                            if pinned { PinGlyph().padding(.trailing, -2) }
                            if p != nil { corner() }
                        }
                        .frame(minHeight: p != nil || pinned ? (p != nil ? 15 : mini ? 17 : 18) : nil)
                        .layoutValue(key: HeadLayout.Trailing.self, value: true)
                    }
                    action()
                }
                if let from { FromLine(task: from) }
                if let hit { Highlighted(text: hit, query: mark).font(.system(size: 13)).foregroundStyle(Color.csSecondary).lineLimit(2).fixedSize(horizontal: false, vertical: true) }
                // Without a project line (inside a project), when it was started stands at this one's end.
                if line != nil || (time != nil && p == nil) {
                    HStack(alignment: .firstTextBaseline, spacing: 10) {
                        StatusLed(dot: beat == nil && line != nil ? dot : nil, tint: line?.lead ?? .csBody) {
                            (line?.styled ?? Text(verbatim: "")).font(.system(size: 13)).lineSpacing(1.5)
                                .lineLimit(lineLines).truncationMode(.tail).fixedSize(horizontal: false, vertical: true)
                                .frame(maxWidth: .infinity, alignment: .leading)
                        }
                        if p == nil { corner() }
                    }
                }
                if let beat { StatusLed(dot: dot, tint: .csRunText) { BeatLine(words: beat) }.padding(.top, 1) }
                if let from { KidsLine(id: from.id) }
                if let cost { cost.padding(.top, 2) }
            }
        }
        .padding(.horizontal, mini ? 14 : 16).padding(.vertical, mini ? 11 : 13)
        .frame(maxWidth: .infinity, alignment: .leading)
        .contentShape(Rectangle())
        .onHover { over = $0 }
    }

    /// When it was started; with the pointer on the card, “Ignore” in its place.
    @ViewBuilder private func corner() -> some View {
        let shows = over && (hide != nil || away)
        ZStack(alignment: .trailing) {
            if let time { StartedText(at: time).opacity(shows ? 0 : 1) }
            if shows {
                HStack(spacing: 8) {
                    if away {
                        Image(systemName: "arrow.up.forward").font(.system(size: 11, weight: .semibold)).foregroundStyle(Color.csSecondary)
                            .help(L("dock.toTheirs")).accessibilityLabel(L("dock.toTheirs"))
                    }
                    if let hide { Button(L("tasks.hide"), action: hide).buttonStyle(PillStyle(kind: .mild, height: 28, font: 12, hPad: 10)).fixedSize() }
                }
                // No higher than the line it is in, and a little up: clear of the title under it.
                .frame(height: 15).fixedSize().offset(y: -3)
            }
        }
    }
}

extension ListRow where Action == EmptyView {
    init(project: String?, time: String? = nil, dot: TaskDot? = nil, pinned: Bool = false, title: String, hit: String? = nil, line: StateLine? = nil, lineLines: Int = 1,
         beat: String? = nil, dial: Dial? = nil, cost: CostLine? = nil, mark: String = "", hide: (() -> Void)? = nil, away: Bool = false,
         from: TaskItem? = nil) {
        self.init(project: project, time: time, dot: dot, pinned: pinned, title: title, hit: hit, line: line, lineLines: lineLines, beat: beat, dial: dial, cost: cost,
                  mark: mark, hide: hide, away: away, from: from) { EmptyView() }
    }
}

/// A card that is clicked anywhere but on its buttons.
struct ClickCard: ViewModifier {
    var picked = false
    let act: () -> Void
    func body(content: Content) -> some View {
        content
            .cardBox(fill: picked ? .csPicked : .csCard)
            .hoverable()
            .onTapGesture(perform: act)
            .accessibilityElement(children: .combine)
            .accessibilityAddTraits(.isButton)
            .accessibilityAction(.default, act)
    }
}

extension View {
    func clickCard(picked: Bool = false, _ act: @escaping () -> Void) -> some View { modifier(ClickCard(picked: picked, act: act)) }
}

/// A task on a list, on Home, “Task” and in the search: how it stands with its ring, and on “Task” what it used.
struct WorkRow: View {
    let task: TaskItem
    let state: TaskState
    /// The computer is not answering: whether it moves is not known, nothing turns.
    var offline = false
    /// On “Task”.
    var cost = false
    /// Inside its project: the project is not said again.
    var bare = false
    var picked = false
    var mark = ""
    var hide: (() -> Void)? = nil
    /// “Mark read” (for tasks with a new result, so they can be cleared without opening) and “Pin”, “Unpin” (task page), in the right-click menu.
    var seen: (() -> Void)? = nil
    var pin: TaskPin? = nil
    /// “Split off from “…”” under the name: everywhere a task is listed (Home's “Working” too).
    var showsFrom = true
    /// In a list by when each last began to work: the corner says that time.
    var latest = false
    let open: () -> Void

    var body: some View {
        // The status line says it all on one line, no wrapping, the second half is cut when it does not fit, and the first words (“Needs you”) always stay whole.
        // When the computer does not answer it is unknown whether it is moving: the grey dot does not pulse.
        ListRow(project: bare ? nil : task.project, time: Fmt.corner(latest ? TaskOrder.lastBegan(task) : task.startedAt), dot: offline && state.dot == .run ? .still : state.dot,
                pinned: task.pinned, title: task.title, line: state.line.isEmpty ? nil : state.line,
                beat: offline ? nil : state.beat?.words,
                dial: state.works ? Dial(at: state.at, quiet: state.quiet) : nil, cost: cost ? CostLine(task) : nil, mark: mark, hide: hide,
                away: Terminals.shared.away(task.id), from: showsFrom ? task : nil)
            .clickCard(picked: picked) { Terminals.shared.go(task.id, else: open) }
            .taskMenu(open: { Terminals.shared.go(task.id, else: open) }, hide: hide, seen: seen, pin: pin, task: task)
    }
}

/// “Pin”, “Unpin”: whether it is pinned now, and what a click does.
struct TaskPin {
    let on: Bool
    let act: () -> Void
}

extension View {
    /// What a long press has on the phone: Open, Mark read, Pin / Unpin, Ignore.
    /// `task`: “People ›” too (task-people.md; a task open in its terminal has no conversation page to add people on).
    func taskMenu(open: @escaping () -> Void, hide: (() -> Void)?, seen: (() -> Void)? = nil, pin: TaskPin? = nil, task: TaskItem? = nil) -> some View {
        contextMenu {
            Button(L("btn.open"), action: open)
            if let task { TaskPeopleSubmenu(task: task) }
            if let seen { Button(L("tasks.seen"), action: seen) }
            if let pin { Button(L(pin.on ? "tasks.unpin" : "tasks.pin"), action: pin.act) }
            if let hide { Button(L("tasks.hide"), action: hide) }
        }
    }
}

/// One that is done and waits for a step of the person's, the same on Home and “Task”: what it did
/// this time, and one small button. “Merge” pressed here (as on the phone): the button turns into a
/// green tick of the same size, the third line says “Merging into {main}”, then “Merged into {main}” before the row goes; the
/// window done with its turn and not merged: an orange line, and the tick is “Retry”. Not sent, out of date or answered
/// elsewhere: as before.
struct HalfwayRow: View {
    let task: TaskItem
    let kind: Halfway
    let store: StateStore
    /// The card with what it did; without one there is nothing to merge with.
    let merge: Card?
    var cost = false
    var bare = false
    var picked = false
    var hide: (() -> Void)? = nil
    /// As on WorkRow: not on Home.
    var showsFrom = true
    /// As on WorkRow.
    var latest = false
    let open: () -> Void

    var body: some View {
        let look = kind == .merge ? store.mergeLook(task, card: merge) : nil
        let took = look == nil && store.mergeTaken(task), sending = look == nil && (merge?.sending == .sending || merge?.sending == .slow)
        ListRow(project: bare ? nil : task.project, time: Fmt.corner(latest ? TaskOrder.lastBegan(task) : task.startedAt), dot: .off, pinned: task.pinned, title: task.title, line: line(look, took: took, sending: sending),
                lineLines: 2, cost: cost ? CostLine(task) : nil, hide: hide, from: showsFrom ? task : nil) {
            if look != nil || kind != .merge || merge != nil || took {
                RowButton(label: look == .stopped ? L("merge.again") : kind.button, done: look != nil && look != .stopped, act: press)
                    .disabled(took || sending).opacity(took || sending ? 0.45 : 1)
            }
        }
        .clickCard(picked: picked, open)
        .taskMenu(open: open, hide: hide, task: task)
        .animation(Motion.move, value: look)
    }

    /// The main line the merge goes into (「main」 when nothing says).
    private var main: String { task.mainBranch ?? merge?.mainBranch ?? "main" }

    private func line(_ look: StateStore.MergeLook?, took: Bool, sending: Bool) -> StateLine {
        switch look {
        case .merging?: return StateLine(tag: L("merge.mergingTo %@", main), tone: .run)
        case .slow?: return StateLine(text: L("send.slow"))
        case .merged?: return StateLine(tag: L("merge.mergedTo %@", main), tone: .run)
        case .stopped?: return StateLine(tag: L("merge.stopped"), tone: .wait)
        case nil: break
        }
        if kind == .merge {
            if took { return StateLine(tag: L("send.delivered"), tone: .run) }
            if merge?.sending == .slow { return StateLine(text: L("send.slow")) }
            if sending { return StateLine(text: L("send.sending %@", kind.button)) }
            if merge?.sending == .unsent { return StateLine(tag: L("merge.unsent"), tone: .quiet) }
        }
        return StateLine(text: kind.did(task, merge: merge))
    }

    private func press() {
        switch kind {
        case .merge: store.pressMerge(task, card: merge)
        case .verify:
            store.act(["type": "verify", "task_id": task.id])
            JustVerified.note(task.id)
        // To the version it would go out with, what it takes along and “Ask the window to publish”.
        case .release: open()
        }
    }
}

/// The small button on a card (Merge, Release, Verified, Start, Open, Done): a flat block of light orange, dark words
/// (not glass). `done`: a green tick of the same size in its place, not a
/// faded button left there.
struct RowButton: View {
    let label: String
    var done = false
    let act: () -> Void
    @Environment(\.miniType) private var mini
    var body: some View {
        Button(action: act) {
            ZStack {
                Text(label).opacity(done ? 0 : 1)
                if done {
                    Image(systemName: "checkmark").font(.system(size: 13, weight: .bold)).transition(.scale(scale: 0.6).combined(with: .opacity))
                }
            }
        }
        .buttonStyle(PillStyle(kind: done ? .ok : .soft, height: mini ? 28 : 30, font: 13, hPad: 14)).fixedSize()
        .disabled(done)
        .animation(Motion.move, value: done)
        .accessibilityLabel(label)
    }
}

/// How far a running task is, in front of it: the steps done as green on a grey ring and 「3/5」 (done of all) in
/// it, a dot where the window listed none; red once it is quiet for long. Flat and still: something always turning
/// costs the computer. Never an empty ring: a short start even at 0.
struct Dial: View {
    struct At: Equatable { var n: Int; var total: Int }
    let at: At?
    var quiet = false
    static let size: CGFloat = 40
    @Environment(\.onInset) private var onInset

    var body: some View {
        let w: CGFloat = 5
        ZStack {
            Circle().strokeBorder(onInset ? Color.csRingTrackOn : .csRingTrack, lineWidth: w)
            Circle().inset(by: w / 2).trim(from: 0, to: Self.arc(at))
                .stroke(quiet ? Color.csRed : Color.csGreen, style: StrokeStyle(lineWidth: w, lineCap: .round))
                .rotationEffect(.degrees(-90))
            if let at {
                Text(verbatim: at.total > 9 ? "\(at.n)" : "\(at.n)/\(at.total)").font(.system(size: 12, weight: .bold, design: .rounded))
                    .monospacedDigit().foregroundStyle(Color.csText).fixedSize()
            } else {
                Circle().fill(quiet ? Color.csRed : Color.csGreen).frame(width: 7, height: 7)
            }
        }
        .frame(width: Self.size, height: Self.size)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(at.map { L("step.done %lld %lld", $0.n, $0.total) } ?? "")
    }

    /// The share of the ring drawn: the steps done, at least a short start (the phone's `dialArc`).
    static let start: CGFloat = 0.05
    static func arc(_ at: At?) -> CGFloat {
        guard let at, at.total > 0 else { return start }
        return max(start, CGFloat(min(at.n, at.total)) / CGFloat(at.total))
    }
}

/// The last line of a card on “Task”: the model, what the task used, and at the
/// right, a little heavier, what that costs, so that the money of one card stands under the next. Short of room
/// the usage gives way; the money is always whole.
struct CostLine: View {
    let model: String?, usage: String?, money: String?

    nonisolated init?(model: String? = nil, usage: String? = nil, money: String? = nil) {
        guard model != nil || usage != nil else { return nil }
        self.model = model
        self.usage = usage
        self.money = money
    }
    nonisolated init?(_ t: TaskItem) { self.init(model: t.modelLabel, usage: t.usageShort, money: t.usageMoney) }

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 10) {
            if let model { Text(verbatim: model).lineLimit(1).fixedSize() }
            Text(usage ?? "").lineLimit(1).truncationMode(.tail).frame(maxWidth: .infinity, alignment: .leading)
            // Money and usage in the same kind of text: grey, not bold, the same size (money used to be a step heavier); the whole row is the same size as the third line
            if let money { Text(verbatim: money).lineLimit(1).fixedSize() }
        }
        .font(.system(size: 13)).foregroundStyle(Color.csSecondary)
    }
}

/// A line of small grey words in the middle, with a chevron (Later 2, See 30 more, 5 ignored): quiet, it must
/// not look like another thing to do.
struct QuietLine: View {
    let text: String
    /// Opens right under it; nil: leads somewhere else.
    var open: Bool? = nil
    let act: () -> Void
    @State private var hover = false
    var body: some View {
        Button(action: act) {
            HStack(spacing: 4) {
                Text(text).font(.system(size: 13, weight: .medium))
                if let open {
                    Image(systemName: open ? "chevron.up" : "chevron.down").font(.system(size: 9, weight: .semibold)).accessibilityHidden(true)
                }
            }
            .foregroundStyle(hover ? Color.csBody : Color.csSecondary)
            .padding(.horizontal, 12).frame(minHeight: 30).contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .onHover { hover = $0 }
        .frame(maxWidth: .infinity)
        .accessibilityValue(open.map { $0 ? "expanded" : "collapsed" } ?? "")
    }
}

/// The heading over a list: a size above what is in it, no count, “All” on the right where there are more.
struct ListHead: View {
    let title: String
    var all: String? = nil
    /// Right under the lone “Later” line (nothing waiting above it): only the space between cards.
    var tight = false
    var act: () -> Void = {}
    /// A button at its right (“Today”'s “Think”).
    var trailing: AnyView? = nil
    @Environment(\.miniType) private var mini
    var body: some View {
        HStack(alignment: .center, spacing: 8) {
            Text(title).font(.system(size: mini ? 15 : 17, weight: .bold)).foregroundStyle(Color.csText).fixedSize(horizontal: false, vertical: true)
                .accessibilityAddTraits(.isHeader)
            Spacer(minLength: 8)
            if let trailing { trailing }
            if let all {
                Button(all, action: act).buttonStyle(.plain).font(.system(size: 13)).foregroundStyle(Color.csSecondary).fixedSize()
            }
        }
        .padding(.horizontal, mini ? 6 : 8).padding(.top, tight ? 0 : mini ? 8 : 12)
    }
}

extension Fmt {
    /// “just now” under a minute, else “21 min ago”, “2 hr ago”, “3 days ago”: when a project last moved, never a task.
    static func ago(_ m: Int) -> String { m < 1 ? L("time.justNow") : L("ago.ago %@", waited(m)) }

    /// Minutes since a date (nil → 0).
    static func minutes(since d: Date?, now: Date = Date()) -> Int {
        guard let d else { return 0 }
        return max(0, Int(now.timeIntervalSince(d) / 60))
    }

    /// “+86 lines  -4 lines”; the half that is 0 is left out; nil when both are 0 or unknown.
    static func lines(add: Int?, del: Int?) -> String? {
        var parts: [String] = []
        if let a = add, a > 0 { parts.append(L("lines.add %lld", a)) }
        if let d = del, d > 0 { parts.append(L("lines.del %lld", d)) }
        return parts.isEmpty ? nil : parts.joined(separator: "  ")
    }

    /// “Usage 3.2M” (usage in 10k and 100M units with the word Usage in front).
    static func usage(_ n: Int) -> String { L("usage.n %@", tokens(n)) }
}

extension CmdExplain {
    /// The command in one plain sentence: its steps joined with “; ”, “N more steps” after; nil when
    /// the core could not read it (impact `unknown` or no steps), then only the raw command shows.
    var plain: String? {
        guard impact != "unknown", !steps.isEmpty else { return nil }
        var t = steps.map(StepText.of).joined(separator: L("explain.join"))
        if let m = more, m > 0 { t += L("explain.joinMore %lld", m) }
        return t
    }
}

/// A command shown with its plain words first and the raw text under it in small grey type;
/// a command the core could not read shows only the raw text.
struct PlainCommand: View {
    let command: String
    let explain: CmdExplain?
    var size: CGFloat = 13
    var rawLines: Int = 2
    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            if let p = explain?.plain {
                Text(p).font(.system(size: size)).foregroundStyle(Color.csText)
                    .fixedSize(horizontal: false, vertical: true)
                Text(command).font(.system(size: size - 1.5, design: .monospaced)).foregroundStyle(Color.csSecondary)
                    .lineLimit(rawLines).truncationMode(.middle)
            } else {
                Text(command).font(.system(size: size - 0.5, design: .monospaced)).foregroundStyle(Color.csText)
                    .lineLimit(rawLines + 1).fixedSize(horizontal: false, vertical: true)
            }
        }
    }
}

/// A file in a change list: the file's name first, its folder after in small grey type.
struct FileName: View {
    let path: String
    var size: CGFloat = 13
    var body: some View {
        let (dir, name) = FileName.split(path)
        VStack(alignment: .leading, spacing: 1) {
            Text(name).font(.system(size: size, design: .monospaced)).foregroundStyle(Color.csText)
                .lineLimit(1).truncationMode(.middle)
            if let dir {
                Text(dir).font(.system(size: max(size - 1, 12))).foregroundStyle(Color.csSecondary)
                    .lineLimit(1).truncationMode(.middle)
            }
        }
    }
    /// 「apps/mobile/src/a/b/c.tsx」 → (「apps/mobile/…/b」, 「c.tsx」); a bare name has no folder.
    static func split(_ path: String) -> (String?, String) {
        let parts = path.split(separator: "/").map(String.init)
        guard parts.count > 1 else { return (nil, path) }
        let name = parts.last!
        let dirs = Array(parts.dropLast())
        let dir = dirs.count > 3 ? ([dirs[0], dirs[1], "…", dirs.last!]).joined(separator: "/") : dirs.joined(separator: "/")
        return (dir, name)
    }
}


// Tasks split off from another one (on the phone the same): every list
// stays one card a task in its own order; the one split off says where from in a small grey line under its name,
// and the one it came from lists them in its 「···」.

/// The tasks as the computer last sent them, to name the one a task was split off from and list those split off.
/// Written on the main thread only, when the tasks change (StateStore).
enum Split {
    nonisolated(unsafe) static var known: [TaskItem] = []

    /// The name of the task `t` was split off from; none when it was not, or that one is not here any more.
    static func from(_ t: TaskItem, in tasks: [TaskItem] = known) -> String? {
        guard let p = t.parent, let up = tasks.first(where: { $0.id == p }) else { return nil }
        let n = up.title.trimmingCharacters(in: .whitespacesAndNewlines)
        return n.isEmpty ? nil : n
    }

    /// The tasks split off from `id`, the newest at work first; the ones swiped out of the lists too, they go on (as
    /// on the phone, `split.ts`).
    static func off(_ id: String, in tasks: [TaskItem] = known) -> [TaskItem] {
        tasks.filter { $0.parent == id && $0.id != id }
            .sorted { ($0.lastTurnAt ?? $0.lastActivity ?? .distantPast) > ($1.lastTurnAt ?? $1.lastActivity ?? .distantPast) }
    }

    /// How many were split off from `id` and how many of them are at work (busy, their window neither stopped nor closed):
    /// the line “N split off, all running” on that one's own card (as the phone's `split.ts`). None when none.
    static func kids(_ id: String, in tasks: [TaskItem] = known) -> (n: Int, running: Int)? {
        let off = tasks.filter { $0.parent == id && $0.id != id }
        guard !off.isEmpty else { return nil }
        return (off.count, off.filter { $0.busy && $0.window != "stopped" && $0.window != "closed" }.count)
    }

    /// “Split off from “X”” in the words before and after the name, so the name alone is made bold (each language puts it
    /// elsewhere; one without it has the whole sentence before).
    static func around() -> (before: String, after: String) {
        let mark = "\u{1}"
        let s = L("task.from %@", mark)
        guard let r = s.range(of: mark) else { return (s, "") }
        return (String(s[..<r.lowerBound]), String(s[r.upperBound...]))
    }

    /// The whole line as one `Text`: the name bold in the darkest grey, the rest as dark as the card's project line.
    static func line(_ name: String) -> Text {
        let (b, a) = around()
        return Text(verbatim: b).foregroundStyle(Color.csBody) + Text(verbatim: name).fontWeight(.semibold).foregroundStyle(Color.csText)
            + Text(verbatim: a).foregroundStyle(Color.csBody)
    }
}

/// Opens another task's detail in the main window (the “···” list); none in the mini window. (Not the line “Split off from “…””:
/// a click on it is a click on its card.)
struct TaskOpener: Equatable {
    let go: (String) -> Void
    static func == (a: TaskOpener, b: TaskOpener) -> Bool { true }
}

extension EnvironmentValues { @Entry var openTask: TaskOpener? = nil }

/// “↳ Split off from “Tidy Home””: one small line, the system's turning arrow before it, the name bold in the darkest grey and the
/// rest as dark as the card's project line (`csBody`, as `ProjectName`). Not a button of its own — a click on it is a click on its card, which opens
/// that card's own task (it was `csSecondary` and went to the parent).
struct FromLine: View {
    let task: TaskItem
    @Environment(\.miniType) private var mini

    var body: some View {
        if let name = Split.from(task) {
            HStack(spacing: 4) {
                SplitArrow(size: mini ? 9.5 : 10)
                Split.line(name).font(.system(size: mini ? 12 : 12.5)).lineLimit(1).truncationMode(.middle)
            }
            .help(name)
        }
    }
}

/// The system's turning arrow before “Split off from “X”” and “N split off”.
struct SplitArrow: View {
    let size: CGFloat
    var body: some View {
        Image(systemName: "arrow.turn.down.right").font(.system(size: size, weight: .semibold)).foregroundStyle(Color.csBody)
            .accessibilityHidden(true)
    }
}

/// The last line on the card of one that others were split off from: “↳ 2 split off, all running”, “3 split off, 2 running”
/// (as the phone's `KidsLine`; “Working” as the official sidebar says it,
/// nothing on what the person has not done). None at work any more: no line (「···」 still lists them). Not a button of its own.
struct KidsLine: View {
    let id: String
    @Environment(\.miniType) private var mini

    var body: some View {
        if let k = Split.kids(id), k.running > 0 {
            HStack(spacing: 4) {
                SplitArrow(size: mini ? 9.5 : 10)
                Text(k.running >= k.n ? L("task.kidsAll %lld", k.n) : L("task.kidsSome %lld %lld", k.n, k.running))
                    .font(.system(size: mini ? 12 : 12.5)).foregroundStyle(Color.csBody).lineLimit(1)
            }
        }
    }
}

/// “Checked” clicked here a moment ago: its “Undo” shows 4 seconds, then the row stays without it
/// (it used to hang on for good).
@MainActor enum JustVerified {
    private static var at: [String: Date] = [:]
    static func note(_ id: String) { at[id] = Date() }
    static func fresh(_ id: String) -> Bool { at[id].map { Date().timeIntervalSince($0) < Motion.undo } ?? false }
}
