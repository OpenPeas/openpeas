// A suggestion in full: in its card on "Today", over the list on Home when one of "Today’s suggestions" is
// picked. What to do, who does it, the records it read (folded), "Tell Claude", then at the
// bottom the one solid orange button (Start, Open it, Done) with what it does, "Later", "Ignore" and, for one Claude could
// do, "Already done". No "Stop suggesting this" here any more; "Don't suggest again" is said by the reason picked after
// "Ignore". "Time to revisit" keeps "Ignore" (remind tomorrow) and "Dismiss". In its card it is short: what to do in plain
// type, who does it in a grey line, everything else behind two quiet words.

import SwiftUI

struct SuggestionDetail: View {
    enum Item {
        case suggestion(Suggestion)
        case later(LaterItem, batch: String)
        case revisit(Revisit)

        /// What is seldom pressed: "Already done" for one Claude could do, "Dismiss" under "Time to revisit".
        var rare: RareAct? {
            switch self {
            case .suggestion(let s): s.cannotHelp ? nil : .done
            case .later(let x, _): x.cannotHelp ? nil : .done
            case .revisit: RareAct(label: L("today.noRemind"), action: "stop_reminding")
            }
        }
    }

    let store: StateStore
    let item: Item
    /// The project's name when this computer has it.
    let project: String?
    let go: SuggestionGo
    /// `later`, `ignore`, `done`, `snooze`, `stop_reminding`: sent by the page, which keeps the line.
    let act: (String) -> Void
    @State private var note = ""
    @FocusState private var telling: Bool
    @State private var noted = false
    /// In its card: which of the two quiet words is open.
    private enum More { case records, tell }
    @State private var more: More?
    @Environment(\.inPlace) private var inPlace

    var body: some View {
        if inPlace { VStack(alignment: .leading, spacing: 10) { brief }.id(key) } else { pane }
    }

    /// In its card, whose head says the title and why, and whose buttons stand under this.
    @ViewBuilder private var brief: some View {
        let (what, who, basis, tell): (String?, String?, [(text: String, verified: Bool)], (String, String)?) = switch item {
        case .suggestion(let s): (s.detail, s.cannotHelp ? nil : Self.whoLine(s), s.basis, (s.id, s.batchId))
        case .later(_, let batch): (nil, nil, [], ("", batch))
        case .revisit(let r): (r.quote == r.note ? nil : r.quote.map { L("today.youSaid") + L("log.colon") + $0 }, nil, [], nil)
        }
        if let what { Text(what).font(.system(size: 14)).lineSpacing(3).fixedSize(horizontal: false, vertical: true) }
        if let who { Text(who).font(.system(size: 12)).foregroundStyle(Color.csSecondary).fixedSize(horizontal: false, vertical: true) }
        HStack(spacing: 16) {
            if !basis.isEmpty { word(L("explain.details"), .records) }
            if tell != nil { word(L("today.tellClaude"), .tell) }
            Spacer(minLength: 0)
            if let r = item.rare {
                Button(r.label) { act(r.action) }.buttonStyle(.plain).font(.system(size: 13, weight: .medium)).foregroundStyle(Color.csSecondary).fixedSize()
            }
        }
        .padding(.vertical, 2)
        if more == .records { Self.records(basis) }
        if more == .tell, let tell { tellBox(item: tell.0, batch: tell.1) }
    }

    private func word(_ t: String, _ m: More) -> some View {
        Button { withAnimation(Motion.move) { more = more == m ? nil : m } } label: {
            HStack(spacing: 4) {
                Text(t).font(.system(size: 13, weight: .medium))
                Image(systemName: more == m ? "chevron.up" : "chevron.down").font(.system(size: 9, weight: .semibold)).accessibilityHidden(true)
            }
            .foregroundStyle(Color.csSecondary).contentShape(Rectangle())
        }
        .buttonStyle(.plain).fixedSize()
    }

    private var pane: some View {
        VStack(spacing: 0) {
            ScrollView { VStack(alignment: .leading, spacing: 14) { content }.padding(26) }
            actions
        }
        .id(key)
    }

    private var key: String {
        switch item {
        case .suggestion(let s): s.stableKey
        case .later(let x, _): x.stableKey
        case .revisit(let r): r.stableKey
        }
    }

    @ViewBuilder private var content: some View {
        switch item {
        case .suggestion(let s):
            ItemHead(project: project, title: s.title, titleSize: 20, titleLines: 4)
            if let w = s.why { Self.section(L("today.why"), w) }
            if let d = s.detail { Self.section(L("today.what"), d) }
            Text(Self.whoLine(s)).font(.system(size: 13)).foregroundStyle(Color.csSecondary).fixedSize(horizontal: false, vertical: true)
            if !s.basis.isEmpty { RecordsFold(basis: s.basis).id(s.id) }
            tellClaude(item: s.id, batch: s.batchId)
        case .later(let x, let batch):
            ItemHead(project: project, title: x.title, titleSize: 20, titleLines: 4, line: Text(L("today.laterHead")))
            if let w = x.why { Self.section(L("today.why"), w) }
            tellClaude(item: "", batch: batch)
        case .revisit(let r):
            ItemHead(project: project, title: r.title, titleSize: 20, titleLines: 4, line: Text(L("today.revisit")))
            Self.section(L("today.youSaid"), r.quote ?? r.note ?? "—")
        }
    }

    /// "Tell Claude": a line for the next suggestions, read before Claude's
    /// own guesses.
    private func tellClaude(item: String, batch: String) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(L("today.tellClaude")).font(.system(size: 15, weight: .bold))
            tellBox(item: item, batch: batch)
        }
    }

    private func tellBox(item: String, batch: String) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(L("today.tellSmall")).font(.system(size: 12)).foregroundStyle(Color.csSecondary).fixedSize(horizontal: false, vertical: true)
            if noted {
                Label(L("today.tellSaved"), systemImage: "checkmark").font(.system(size: 13)).foregroundStyle(Color.csOkFg)
            } else {
                let text = note.trimmingCharacters(in: .whitespacesAndNewlines)
                let tell = {
                    guard !text.isEmpty else { return }
                    store.act(["type": "dailyAction", "action": "feedback", "item_id": item, "stable_key": key, "batch_id": batch, "note": text])
                    noted = true
                    note = ""
                }
                WriteArea(text: $note, label: L("today.tellPlaceholder"), hint: L("today.tellPlaceholder"), focused: $telling, send: tell, id: "tell.words").modifier(WriteInset())
                    // Kept like the other boxes.
                    .onAppear { if note.isEmpty, let d = Drafts.shared.tell[key] { note = d } }
                    .onChange(of: note) { _, n in Drafts.shared.tell[key] = n.isEmpty ? nil : n }
                HStack {
                    Spacer(minLength: 0)
                    Button(L("today.tellSend"), action: tell)
                        .buttonStyle(PillStyle(kind: text.isEmpty ? .disabled : .soft, height: 34, font: 13.5)).fixedSize()
                        .disabled(text.isEmpty)
                }
            }
        }
    }

    /// What to do about it, at the bottom.
    @ViewBuilder private var actions: some View {
        let (later, revisit): (Bool, Bool) = switch item {
        case .suggestion: (true, false)
        case .later: (false, false)
        case .revisit: (true, true)
        }
        VStack(spacing: 8) {
            // The same row as on the open card in the list: Ignore · Later · the main one, one row, the very same buttons (SuggestionButtons). "Time to revisit"'s
            // Ignore means "remind tomorrow" ("snooze"), as on its card.
            SuggestionButtons(showLater: later, go: go) { a in act(a == "ignore" && revisit ? "snooze" : a) }
            if go.long == L("today.start") { small(L("today.startSmall")) }
            // What the card doesn't have ("Already done", "Dismiss") stays off that row, on its own under it, so no
            // language squeezes four into the width (6-language sweep: "No recordármelo más").
            if let r = item.rare { Button(r.label) { act(r.action) }.buttonStyle(PillStyle(kind: .mild, height: 40, font: 14)) }
            small(L(revisit ? "today.hintRevisit" : later ? "today.hintLaterIgnore" : "today.hintIgnore").replacingOccurrences(of: " · ", with: "\n"))
        }
        .padding(.horizontal, 26).padding(.top, 14).padding(.bottom, 18)
        .overlay(alignment: .top) { Rectangle().fill(Color.csLine).frame(height: 1) }
    }

    private func small(_ t: String) -> some View {
        Text(t).font(.system(size: 12)).foregroundStyle(Color.csSecondary).multilineTextAlignment(.center)
            .fixedSize(horizontal: false, vertical: true).frame(maxWidth: .infinity)
    }

    /// What Claude saw in the records, each a line of its own.
    static func records(_ basis: [(text: String, verified: Bool)]) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            ForEach(Array(basis.enumerated()), id: \.offset) { _, b in Text(b.text).fixedSize(horizontal: false, vertical: true) }
        }
        .font(.system(size: 13)).foregroundStyle(Color.csBody)
        .padding(12).frame(maxWidth: .infinity, alignment: .leading)
        .background(RoundedRectangle(cornerRadius: 12, style: .continuous).fill(Color.csInset))
    }

    static func section(_ title: String, _ body: String) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(title).font(.system(size: 15, weight: .bold))
            Text(body).font(.system(size: 14)).lineSpacing(3).fixedSize(horizontal: false, vertical: true)
                .padding(14).frame(maxWidth: .infinity, alignment: .leading)
                .background(RoundedRectangle(cornerRadius: 14).fill(Color.csInset))
        }
    }

    /// Who does it, from `action_kind` / `requires_human`. Nothing about usage or cost
    /// (no quota mention anywhere).
    static func whoLine(_ s: Suggestion) -> String {
        switch s.actionKind {
        case "cannot_help": return L("today.whoYou")
        case "look_only": return L("today.whoLook")
        default: return s.requiresHuman ? L("today.whoRunHuman") : L("today.whoRun")
        }
    }
}

/// Pressed seldom: on a right click, and at the end of an open one's quiet line.
struct RareAct {
    let label: String
    let action: String
    static var done: RareAct { RareAct(label: L("today.doneAlready"), action: "done") }
}

/// "Details: the records Claude read", folded by default (what only the curious need stays folded).
private struct RecordsFold: View {
    let basis: [(text: String, verified: Bool)]
    @State private var open = false

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Button { withAnimation(Motion.move) { open.toggle() } } label: {
                HStack(spacing: 4) {
                    Text(L("today.records")).font(.system(size: 13, weight: .semibold))
                    Image(systemName: open ? "chevron.up" : "chevron.down").font(.system(size: 9, weight: .semibold)).accessibilityHidden(true)
                }
                .foregroundStyle(Color.csSecondary).contentShape(Rectangle())
            }.buttonStyle(.plain)
            if open { SuggestionDetail.records(basis) }
        }
    }
}
