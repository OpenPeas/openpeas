// What a suggestion looks like in a list and what it does, on Home, "Today" and in the mini window
// (the phone's `TodayScreen.tsx`): a card of its own with one small button; opened, the solid
// orange one and "Ignore", "Later" in the faintest. Once handled, one line saying so with "Undo", and after "Ignore" four
// reasons to pick from (none needed). The words are the phone's.

import SwiftUI

/// Something done about a suggestion here a moment ago, kept to show its line (the suggestion
/// itself may have left the list: put off, marked done).
struct Acted: Equatable {
    let action: String
    let title: String
    let item: String
    let batch: String
    var reasonSent = false
    var at = Date()
}

/// A suggestion's main button: Start (a new task filled in), Open (it is about a task there is), Done (Claude can't help).
struct SuggestionGo {
    /// On a card, and where there is room.
    let short: String
    let long: String
    let run: () -> Void

    init(_ short: String, _ long: String, _ run: @escaping () -> Void) { (self.short, self.long, self.run) = (short, long, run) }
    init(start: @escaping () -> Void) { self.init(L("btn.start"), L("today.start"), start) }
    init(done: @escaping () -> Void) { self.init(L("today.done"), L("today.done"), done) }
    init(_ x: Suggestion, in s: UIState, start: @escaping () -> Void, open: @escaping (String) -> Void, done: @escaping () -> Void) {
        if x.cannotHelp { self.init(done: done) }
        else if let id = x.about(s) { self.init(L("btn.open"), L("today.openTask")) { open(id) } }
        else { self.init(start: start) }
    }
}

extension Suggestion {
    /// The task it is about, when it is only to look at it and the task is still there.
    func about(_ s: UIState) -> String? {
        guard actionKind == "look_only", let id = taskId, s.mini.tasks.contains(where: { $0.id == id }) else { return nil }
        return id
    }
}

/// One in a list, not open.
struct SuggestionRow: View {
    let project: String?
    let title: String
    let why: String?
    /// Claude can't help with it: that is what its line says.
    var mine = false
    var picked = false
    let go: SuggestionGo
    /// `later`, `ignore`: on a right click, as a long press has on the phone.
    var act: ((String) -> Void)? = nil
    var showLater = true
    var rare: RareAct? = nil
    let open: () -> Void

    var body: some View {
        ListRow(project: project, title: title, line: (mine ? L("today.whoYou") : why).map { StateLine(text: $0) }, lineLines: 2) { RowButton(label: go.short, act: go.run) }
            .clickCard(picked: picked, open)
            .contextMenu {
                Button(L("today.details"), action: open)
                if let act {
                    if showLater { Button(L("today.later")) { act("later") } }
                    Button(L("today.ignore")) { act("ignore") }
                    if let rare { Button(rare.label) { act(rare.action) } }
                }
            }
    }
}

/// An open suggestion's buttons: Ignore · Later · Start, the main one on the right.
struct SuggestionButtons: View {
    var showLater = true
    let go: SuggestionGo
    let act: (String) -> Void
    @Environment(\.miniType) private var mini

    var body: some View {
        let height: CGFloat = mini ? 36 : 40, font: CGFloat = mini ? 13 : 14
        HStack(spacing: 8) {
            Button(L("today.ignore")) { act("ignore") }.buttonStyle(PillStyle(kind: .mild, height: height, font: font, hPad: 8))
            if showLater { Button(L("today.later")) { act("later") }.buttonStyle(PillStyle(kind: .mild, height: height, font: font, hPad: 8)) }
            Button(go.long, action: go.run).buttonStyle(PillStyle(kind: .primary, height: height, font: font, hPad: 8))
        }
    }
}

/// One that is open, in a list: the rest of it, then its buttons. A click on its head closes it again.
struct SuggestionOpen<More: View>: View {
    let project: String?
    let title: String
    let why: String?
    var mine = false
    var showLater = true
    let go: SuggestionGo
    let act: (String) -> Void
    let close: () -> Void
    @ViewBuilder let more: () -> More
    @Environment(\.miniType) private var mini

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Button(action: close) {
                ItemHead(project: project, title: title, titleSize: mini ? 15 : 17, titleLines: 4,
                         line: why.map { Text($0) }, lineLines: 12).contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            if mine { Text(L("today.whoYou")).font(.system(size: 13, weight: .semibold)).foregroundStyle(Color.csBody).fixedSize(horizontal: false, vertical: true) }
            more()
            SuggestionButtons(showLater: showLater, go: go, act: act)
        }
        .padding(.horizontal, mini ? 14 : 16).padding(.top, mini ? 12 : 14).padding(.bottom, mini ? 14 : 16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .cardBox()
    }
}

/// The line a handled suggestion leaves: what was done, "Undo" (not after "Start": the task is
/// open), and after "Ignore" the reasons ("Not important", "Not right" mean never suggest again).
struct ActedLine: View {
    let acted: Acted
    let undo: () -> Void
    var reason: ((String) -> Void)? = nil
    @Environment(\.miniType) private var mini

    private static let reasons = ["already_done", "not_important", "bad_timing", "wrong"]

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(alignment: .center, spacing: 10) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(acted.title).font(.system(size: 13)).foregroundStyle(Color.csSecondary).lineLimit(2)
                        .fixedSize(horizontal: false, vertical: true)
                    Text(Fmt.flat(L("today.acted." + acted.action))).font(.system(size: 12)).foregroundStyle(Color.csSecondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                // Start: the task is open; remind tomorrow: nothing to take back on the computer.
                if !["start", "snooze"].contains(acted.action) {
                    Button(L("today.undo"), action: undo).buttonStyle(PillStyle(kind: .mild, height: 28, font: 13, hPad: 14)).fixedSize()
                }
            }
            if let reason, ["ignore", "never"].contains(acted.action) {
                if acted.reasonSent {
                    Text(L("today.reasonThanks")).font(.system(size: 12)).foregroundStyle(Color.csSecondary)
                } else {
                    Text(L("today.reasonAsk")).font(.system(size: 12)).foregroundStyle(Color.csSecondary)
                        .fixedSize(horizontal: false, vertical: true)
                        .frame(maxWidth: .infinity, alignment: .leading)
                    FlowLayout(spacing: 6) {
                        ForEach(Self.reasons, id: \.self) { r in
                            Button(L("today.reason." + r)) { reason(r) }
                                .buttonStyle(PillStyle(kind: .mild, height: 28, font: 12, hPad: 11))
                                .fixedSize()
                        }
                    }
                }
            }
        }
        .padding(.horizontal, mini ? 14 : 16).padding(.vertical, 12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .cardBox()
    }
}
