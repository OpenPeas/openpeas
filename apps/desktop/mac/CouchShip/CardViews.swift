// What waits for the person to decide, as the main window, the mini window and a task's conversation draw it
// (on the phone `HomeRows.tsx`, `DecisionCard.tsx`,
// `InWindowCard.tsx`): the title is the thing itself, under it which task, what it does to things as a small
// label, and the buttons from solid orange to the faintest. In a list one is open, the others are a card of
// three lines each. Answering hands `answerCard` to the core; what happened comes back as the card's `sending`.

import AppKit
import SwiftUI

enum CardText {
    /// One's own answer to a single question, as the core takes it (`text:…`).
    static func ownWords(_ words: String) -> String { "text:" + words.trimmingCharacters(in: .whitespacesAndNewlines) }

    /// Which kind it is: “Permission  Run command”, “Question  3 questions”, “Plan approval”…, first on a task's last card.
    static func type(_ c: Card) -> String { Fmt.flat(kindWords(c)) }

    private static func kindWords(_ c: Card) -> String {
        switch c.kind {
        case "permission":
            switch c.permKind {
            case "run": L("type.permRun")
            case "edit": L("type.permEdit")
            case "web": L("type.permWeb")
            default: L("type.permOther")
            }
        case "question":
            c.atComputer != nil ? L("atComputer.tag")
                : c.proposal != nil ? L("proposal.tag")
                : c.closing == true ? L("type.closing")
                : c.parts.count > 1 ? L("type.questionParts %lld", c.parts.count)
                : c.multi == true ? L("type.questionMulti") : c.freeText == true ? L("type.questionFree") : L("type.question")
        case "plan": L("type.plan")
        case "merge": L("merge.type")
        case "release": L("type.release")
        default: L("type.unknown")
        }
    }

    /// The thing itself, its heading: what a command does, not “Run command:” and the like in front of it.
    static func title(_ c: Card, task: TaskItem?) -> String {
        switch c.kind {
        case "permission":
            switch c.permKind {
            case "run": return c.title ?? (c.commandLines > 6 ? L("card.longCommand %lld", c.commandLines) : L("card.runOne"))
            case "edit": return L("card.editFile %@", (c.file as NSString?)?.lastPathComponent ?? c.file ?? "")
            case "web": return site(c.url).map { L("card.readSite %@", $0) } ?? L("card.readWeb")
            default:
                // The desktop app's own approval to raise a task's mode: in plain words.
                if let m = setModeAsk(c) { return L("mode.askSet %@", L("mode." + m)) }
                return L("card.useTool %@", toolName(c.tool ?? ""))
            }
        case "question":
            if let a = c.atComputer { return a.what.nonEmpty ?? c.question ?? "" }
            if let p = c.proposal { return p.wait == true ? L("proposal.waitTitle") : (p.title.nonEmpty ?? c.question ?? "") }
            if c.parts.count > 1 { return L("card.answerParts %lld %@", c.parts.count, task?.title ?? "") }
            if c.freeText == true { return L("card.answerN %@", task?.title ?? "") }
            return c.question ?? c.title ?? ""
        case "plan": return c.title ?? task?.title ?? L("type.plan")
        case "merge": return c.doneList.isEmpty ? L("merge.noList %@", c.mainBranch ?? "main") : L("merge.doneTitle")
        case "release": return L("release.title %@", Fmt.project(c.project ?? task?.project))
        default: return c.title ?? L("card.unknown")
        }
    }

    /// In a task's own row, after “Needs your OK”“Waiting on you”: what it is, without the task's name (it is the line above).
    static func asks(_ c: Card) -> String? {
        if c.kind == "question", c.parts.count > 1 || c.freeText == true { return (c.parts.first?.question ?? c.question)?.nonEmpty }
        return title(c, task: nil).nonEmpty
    }

    /// 「apple.com」 of a web address; nil when it is not one.
    static func site(_ url: String?) -> String? {
        guard let h = url.flatMap({ URL(string: $0)?.host() }), !h.isEmpty else { return nil }
        return h.hasPrefix("www.") ? String(h.dropFirst(4)) : h
    }

    /// The mode a card of the desktop app's 「switch mode」 tool asks to set; nil for any other card.
    static func setModeAsk(_ c: Card) -> String? {
        guard c.tool == "mcp__ccd_session_mgmt__set_session_permission_mode",
              let d = c.params?.data(using: .utf8),
              let o = try? JSONSerialization.jsonObject(with: d) as? [String: Any],
              let m = o["mode"] as? String, NewTaskForm.modes.contains(m) else { return nil }
        return m
    }

    /// 「github: create pull request」 for `mcp__github__create_pull_request`.
    static func toolName(_ t: String) -> String {
        guard let m = t.wholeMatch(of: /mcp__(.+?)__(.+)/) else { return t }
        return "\(m.1.replacing("_", with: " ")): \(m.2.replacing(/_+/, with: " "))"
    }

    /// One of the five this app has words for; what a newer core calls something else has to be looked at.
    static func known(_ impact: String?) -> String { impact.flatMap { ["read", "local", "remote", "delete"].contains($0) ? $0 : nil } ?? "unknown" }

    /// What it does to things, as the small label (`read`, `local`, `remote`, `delete`, `unknown`); nil for a question.
    static func impact(_ c: Card) -> String? {
        guard c.kind == "permission" else { return nil }
        switch c.permKind {
        case "run": return known(c.explain?.impact)
        case "edit": return "local"
        case "web": return site(c.url) == nil ? nil : "read"
        default: return nil
        }
    }

    /// What it asks of you, in the official wording, the amber line: “Needs you · Allow”, “Needs you · Decide”,
    /// “Needs you · Answer 2 questions”, “Needs you · Review the plan”, “Needs you · See what ships”, then which one it is (what the command does,
    /// what is asked, what the plan is called), on one line, without the task's name. The “Needs you” card on Home and the line waiting on you on the task page say the same.
    static func need(_ c: Card, task: TaskItem?) -> StateLine {
        var tag = L("status.waiting"), what: String? = nil
        switch c.kind {
        case "question" where c.atComputer != nil:
            // “Do at your computer · type the login password in the Terminal prompt”
            tag = L("atComputer.tag")
            what = c.atComputer?.what
        case "question" where c.proposal != nil:
            // “Wants a new task · read the first line of README”
            tag = L("proposal.tag")
            what = c.proposal?.title
        case "question" where c.parts.count > 1:
            tag = L("tasks.stAnswerN %lld", c.parts.count)
            what = c.parts.first?.question
        case "plan":
            tag = L("tasks.stPlan")
            what = c.title
        case "release":
            tag = L("tasks.stRelease")
            what = (c.items ?? []).map(\.name).joined(separator: L("merge.sep"))
        case "permission":
            tag = L("wait.allow")
            what = asks(c)
        default:
            what = asks(c)
        }
        let one = what?.split(whereSeparator: \.isWhitespace).joined(separator: " ").nonEmpty
        return StateLine(tag: tag, tone: .wait, text: one == task?.title ? nil : one)
    }

    /// The top two things of a card that needs a decision (project → window title → what it asks of you; the window title matters most): the boldest is the window title, below it
    /// what it asks of you. When the task is not recognised the boldest is the matter itself, and it is not written again below.
    static func head(_ c: Card, task: TaskItem?) -> (title: String, need: StateLine) {
        var line = need(c, task: task)
        if let name = task?.title.nonEmpty { return (name, line) }
        let own = split(title(c, task: task)).head
        if line.text == own { line.text = nil }
        return (own, line)
    }

    /// The few lines written when a card that must be opened to answer is spread out: one line per question, at most 3, the rest in `more` (“N more questions”);
    /// for a plan its name and first two steps; for a release which items go with it; for others (multi-select, large changes) the question asked. One line each.
    static func goLines(_ c: Card, task: TaskItem?) -> (rows: [String], more: Int) {
        func one(_ s: String?) -> String? { s?.split(whereSeparator: \.isWhitespace).joined(separator: " ").nonEmpty }
        switch c.kind {
        case "question" where c.parts.count > 1:
            return (c.parts.prefix(3).compactMap { one($0.question) }, max(0, c.parts.count - 3))
        case "plan":
            let name = one(c.title).flatMap { $0 == task?.title ? nil : $0 }
            return ([name].compactMap { $0 } + planSteps(c.text), 0)
        case "release":
            return ([one((c.items ?? []).map(\.name).joined(separator: L("merge.sep")))].compactMap { $0 }, 0)
        default:
            return ([one(asks(c))].compactMap { $0 }, 0)
        }
    }

    /// The plan's first steps: the outermost list items of the plan body, only the first line of each step.
    static func planSteps(_ text: String?, most: Int = 2) -> [String] {
        guard let text, !text.isEmpty else { return [] }
        var out: [String] = []
        for b in MD.blocks(text) {
            guard case .li(let depth, let mark, let spans) = b, depth == 0 else { continue }
            let words = spans.map(\.text).joined().split(whereSeparator: \.isNewline).first.map(String.init) ?? ""
            if !words.trimmingCharacters(in: .whitespaces).isEmpty { out.append(mark + " " + words.trimmingCharacters(in: .whitespaces)) }
            if out.count == most { break }
        }
        return out
    }

    /// What the solid orange button says: “Answer”, for a plan “View plan”, for a release “See what ships”.
    static func goButton(_ c: Card) -> String {
        L(c.kind == "plan" ? "home.goPlan" : c.kind == "release" ? "home.goRelease" : "home.goAnswer")
    }

    /// What a button says.
    static func choice(_ id: String, card: Card) -> String {
        switch id {
        case "allow": L("btn.allow")
        case "deny": L("btn.deny")
        case "approve": L("btn.approve")
        case "reject": L("btn.reject")
        // “Allow anything starting with npx vitest from now on”: the kind kept, not the whole line.
        case "allow_always": card.always.map { L("btn.allowAlwaysKind %@", $0) } ?? L("btn.allowAlways")
        case "allow_edits": L("btn.allowEdits")
        case "explain": L("explain.button")
        case "merge": L("merge.btn %@", card.mainBranch ?? "main")
        case "release": L("bar.release")
        default:
            // Own words (`text:…`) show as the words; several picks as their labels; several
            // questions' answers (`parts:`) each so, one after another.
            if let a = PartsAnswer.decode(id) {
                a.enumerated().map { i, x in
                    Self.pick(x, options: i < card.parts.count ? card.parts[i].options : [])
                }.joined(separator: L("q.partsJoin"))
            } else { Self.pick(id, options: card.options ?? []) }
        }
    }

    /// One question's answer as it reads: one's own words, or the picked options' labels.
    static func pick(_ id: String, options: [QuestionOption]) -> String {
        if id.hasPrefix("text:") { return String(id.dropFirst(5)) }
        return id.split(separator: ",").map { p in options.first { $0.id == String(p) }?.label ?? String(p) }.joined(separator: ", ")
    }

    /// Where it came from, in a notification: “{Tasks} · {Project}”.
    static func from(_ task: TaskItem?) -> String {
        guard let t = task else { return "" }
        let p = Fmt.project(t.project)
        return t.title == t.project || t.title == p || p.isEmpty ? t.title : "\(t.title) · \(p)"
    }

    /// A long question in two: its first sentence the title, the rest in plain type (2026-12-04: a whole paragraph in
    /// bold took half the screen). Short ones, and ones of a single sentence, stay whole.
    static func split(_ text: String) -> (head: String, rest: String?) {
        let s = text.trimmingCharacters(in: .whitespacesAndNewlines)
        if s.count <= 40, !s.contains("\n") { return (s, nil) }
        guard let m = s.prefixMatch(of: /[^\n]*?(?:[？！。]|[?!.](?=\s)|(?=\n))[」』”"）)]*/) else { return (s, nil) }
        let head = m.0.trimmingCharacters(in: .whitespaces)
        let rest = s[m.range.upperBound...].trimmingCharacters(in: .whitespacesAndNewlines)
        return head.isEmpty || rest.isEmpty ? (s, nil) : (head, rest)
    }

    /// “iPhone no (Recommended)” → the name, and that Claude recommends it (it goes first in the accent colour; no label).
    static func recommended(_ label: String) -> (label: String, rec: Bool) {
        let cut = label.replacing(/\s*[（(]\s*(?:recommended|推荐)\s*[)）]\s*$/.ignoresCase(), with: "")  // zh-ok: Chinese "recommended" marker
        return cut.isEmpty || cut == label ? (label, false) : (cut, true)
    }

    /// The answer most likely meant: the one Claude recommends, else the first (Claude puts the likeliest first).
    static func lead(_ options: [QuestionOption]) -> Int { options.firstIndex { recommended($0.label).rec } ?? 0 }
}

extension Card {
    /// Several questions asked at once (empty for one question).
    var parts: [QuestionPart] { questions ?? [] }
    /// What is ticked and sent together: several questions, or one that takes several answers.
    var ticked: [QuestionPart] {
        if parts.count > 1 { return parts }
        guard kind == "question", multi == true, freeText != true, let o = options, !o.isEmpty else { return [] }
        return [QuestionPart(question: question ?? "", header: nil, options: o, multi: true)]
    }
    /// What is ticked, in the core's words; nil until every question has an answer.
    func choice(_ a: PartsAnswer) -> String? { ticked.count == 1 ? a.part(0, ticked[0]) : a.choice(ticked) }
    /// The saves' lines, blank ones left out.
    var doneList: [String] { (subjects ?? []).filter { !$0.trimmingCharacters(in: .whitespaces).isEmpty } }
    var lastSaid: String? { lastWords.flatMap { $0.isEmpty ? nil : $0 } }
    /// One of the answers is “Save these changes”: where it is saved is said beside it.
    var saves: Bool { closing == true && (options ?? []).contains { $0.app == "commit" } }
    /// A button to click: an answer with words on it, or one of the desktop app's own.
    private var hasButton: Bool {
        (options ?? []).contains { !$0.label.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || $0.app != nil }
    }
    /// “Claude is asking” with no button to click: not a card on the task's own page. What it asks is the last thing said
    /// above, and the answer is written in the message box. With
    /// buttons it is a card as before; Home's “Needs input” has it either way.
    var askedInTalk: Bool { kind == "question" && closing == true && proposal == nil && atComputer == nil && !hasButton }
    /// A question that asks nothing: no words, no button. The core and the plugin raise none; one from an older core is
    /// shown nowhere: no card is ever only its kind's two words.
    var blankAsk: Bool {
        guard kind == "question", !hasButton, proposal == nil, atComputer == nil else { return false }
        return !([question ?? ""] + parts.map(\.question)).contains { !$0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
    }
}

// MARK: - a command, a change

/// A command in full, broken only at spaces (no ellipsis; 「--」 and
/// 「duration」 fell on two lines because the system breaks after a hyphen). Each word is laid out
/// on its own and a line only ever breaks between words; a word wider than the box wraps inside.
/// “Copy command” on a right click copies the command exactly as it is.
struct CommandWords: View {
    let text: String
    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            ForEach(Array(text.components(separatedBy: "\n").enumerated()), id: \.offset) { _, line in
                SpaceFlow(space: 7.2, lineSpacing: 2) {
                    let words = CommandWords.words(line)
                    ForEach(words.indices, id: \.self) { i in
                        Text(verbatim: words[i]).font(.system(size: 12, design: .monospaced))
                    }
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .contentShape(Rectangle())
        .contextMenu {
            Button(L("card.copyCommand")) {
                NSPasteboard.general.clearContents()
                NSPasteboard.general.setString(text, forType: .string)
            }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(text)
    }

    /// The words of one line; leading spaces (an indented line) kept on the first word.
    nonisolated static func words(_ line: String) -> [String] {
        let indent = String(line.prefix { $0 == " " })
        var w = line.split(separator: " ", omittingEmptySubsequences: true).map(String.init)
        if w.isEmpty { return [" "] }
        w[0] = indent + w[0]
        return w
    }
}

/// Lays its pieces out left to right with `space` between them, starting a new line only between
/// pieces; a piece wider than the line is given the line's width (and wraps inside).
struct SpaceFlow: Layout {
    var space: CGFloat
    var lineSpacing: CGFloat

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        arrange(width: proposal.width ?? .infinity, subviews).size
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        let a = arrange(width: bounds.width, subviews)
        for i in subviews.indices {
            subviews[i].place(at: CGPoint(x: bounds.minX + a.points[i].x, y: bounds.minY + a.points[i].y),
                              proposal: ProposedViewSize(a.sizes[i]))
        }
    }

    private func arrange(width: CGFloat, _ subviews: Subviews) -> (points: [CGPoint], sizes: [CGSize], size: CGSize) {
        var points: [CGPoint] = [], sizes: [CGSize] = []
        var x: CGFloat = 0, y: CGFloat = 0, lineH: CGFloat = 0, maxX: CGFloat = 0
        for s in subviews {
            var sz = s.sizeThatFits(.unspecified)
            if sz.width > width { sz = s.sizeThatFits(ProposedViewSize(width: width, height: nil)) }
            // A point over: what fitted when it was measured fits in the width that gave, rounded.
            if x > 0 && x + sz.width > width + 1 {
                x = 0
                y += lineH + lineSpacing
                lineH = 0
            }
            points.append(CGPoint(x: x, y: y))
            sizes.append(sz)
            x += sz.width + space
            lineH = max(lineH, sz.height)
            maxX = max(maxX, x - space)
        }
        return (points, sizes, CGSize(width: width.isFinite ? min(maxX, width) : maxX, height: y + lineH))
    }
}

/// One step of a command in plain words.
enum StepText {
    static func of(_ s: ExplainStep) -> String {
        let key = "explain.step." + s.k + (s.x == nil ? "" : " %@")
        let t = s.x.map { L(key, $0) } ?? L(key)
        // A step a newer core knows and this app does not: its name, as written.
        return t == key || t.hasPrefix("explain.step.") ? (s.x ?? s.k) : t
    }
}

/// What a command does to things, as a small label: read-only, changes local files, sends over the network, deletes things, read the original first.
struct ImpactTag: View {
    let impact: String
    static func colors(_ impact: String) -> (bg: Color, fg: Color) {
        switch impact {
        case "read": (.csReadBg, .csOkFg)
        case "local": (.csBlueBg, .csBlueText)
        case "remote", "delete": (.csRiskBg, .csRedText)
        default: (.csLookBg, .csIconFg)
        }
    }
    var body: some View {
        let c = Self.colors(impact)
        Text(L("impact." + CardText.known(impact))).font(.system(size: 12, weight: .bold)).foregroundStyle(c.fg)
            .padding(.horizontal, 7).padding(.vertical, 2)
            .background(RoundedRectangle(cornerRadius: 6, style: .continuous).fill(c.bg))
            .fixedSize()
    }
}

/// The small label and the command itself on one line; a click shows all of it. One the computer could not read is
/// open from the start: nobody is to press “Allow” without having seen it.
struct Effect: View {
    let impact: String?
    let command: String?
    /// How many lines of the command show before a click (more than one only where there is no label).
    var lines = 1
    @State private var all: Bool?
    @Environment(\.miniType) private var mini
    @Environment(\.onInset) private var onInset

    var body: some View {
        let open = all ?? (impact == "unknown")
        VStack(alignment: .leading, spacing: 7) {
            if impact != nil || (command != nil && !open) {
                Button { withAnimation(Motion.move) { all = !open } } label: {
                    HStack(alignment: .firstTextBaseline, spacing: 8) {
                        if let impact { ImpactTag(impact: impact) }
                        if let command, !open {
                            Text(verbatim: lines == 1 ? command.split(whereSeparator: \.isWhitespace).joined(separator: " ") : command)
                                .font(.system(size: 12, design: .monospaced)).foregroundStyle(Color.csBody)
                                .lineLimit(lines).truncationMode(.tail).multilineTextAlignment(.leading)
                        }
                        Spacer(minLength: 0)
                    }
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .disabled(command == nil)
                .accessibilityLabel([impact.map { L("impact." + $0) }, command].compactMap { $0 }.joined(separator: ", "))
                .accessibilityValue(open ? "expanded" : "collapsed")
            }
            if let command, open { CommandWords(text: command) }
        }
        .padding(.horizontal, 10).padding(.vertical, 8)
        .background(RoundedRectangle(cornerRadius: mini ? MiniMetrics.insetRadius : 10, style: .continuous).fill(onInset ? Color.csCard : .csInset))
    }
}

/// What allowing a command does, in one sentence whose colour is how far it reaches, and its steps, one a line.
struct ExplainLines: View {
    let explain: CmdExplain
    var body: some View {
        let impact = CardText.known(explain.impact)
        let steps = explain.steps.map(StepText.of)
        VStack(alignment: .leading, spacing: 5) {
            Text(L("explain.impact." + impact)).font(.system(size: 14, weight: .semibold)).foregroundStyle(ImpactTag.colors(impact).fg)
                .fixedSize(horizontal: false, vertical: true)
            ForEach(Array(steps.enumerated()), id: \.offset) { i, t in
                HStack(alignment: .firstTextBaseline, spacing: 6) {
                    if steps.count > 1 { Text("\(i + 1).").monospacedDigit().foregroundStyle(Color.csSecondary) }
                    Text(steps.count == 1 ? L("explain.one %@", t) : t)
                }
                .font(.system(size: 14)).fixedSize(horizontal: false, vertical: true)
            }
            if let more = explain.more, more > 0 {
                Text(L("explain.more %lld", more)).font(.system(size: 13)).foregroundStyle(Color.csSecondary)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

/// A change line by line: removed red, added green, long lines wrap.
struct DiffBlock: View {
    let lines: [DiffLine]
    @Environment(\.miniType) private var mini
    var body: some View {
        let shape = RoundedRectangle(cornerRadius: mini ? MiniMetrics.insetRadius : 10, style: .continuous)
        VStack(alignment: .leading, spacing: 0) {
            ForEach(Array(lines.enumerated()), id: \.offset) { _, l in
                Text(verbatim: (l.op == " " ? "  " : l.op + " ") + l.text)
                    .font(.system(size: 12, design: .monospaced))
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.horizontal, 11).padding(.vertical, 1)
                    .background(l.op == "+" ? Color.csAddBg : l.op == "-" ? Color.csDelBg : Color.clear)
            }
        }
        .padding(.vertical, 6)
        .background(shape.fill(Color.csInset))
        .clipShape(shape)
        .textSelection(.enabled)
    }
}

// MARK: - the buttons

/// One answer of a question: its name and, over the whole width and never cut, what picking it does. Claude's
/// recommendation (else the first) is the solid orange one.
struct AnswerOption: View {
    let option: QuestionOption
    let lead: Bool
    var height: CGFloat = 40
    let act: () -> Void

    var body: some View {
        let x = CardText.recommended(option.label)
        let note = option.description.flatMap { $0.isEmpty ? nil : $0 }
        Button(action: act) {
            VStack(alignment: note == nil ? .center : .leading, spacing: 2) {
                HStack(alignment: .firstTextBaseline, spacing: 7) {
                    Text(x.label).font(.system(size: 14, weight: lead ? .bold : .semibold)).fixedSize(horizontal: false, vertical: true)
                }
                if let note {
                    Text(note).font(.system(size: 13)).lineSpacing(1.5).foregroundStyle(lead ? Color.csDarkText : Color.csBody)
                        .multilineTextAlignment(.leading).fixedSize(horizontal: false, vertical: true)
                }
            }
            .frame(maxWidth: .infinity, alignment: note == nil ? .center : .leading)
            .padding(.horizontal, 14).padding(.vertical, note == nil ? 6 : 9)
        }
        .buttonStyle(BlockStyle(kind: lead ? .primary : .soft, least: height))
        .accessibilityLabel(x.label)
        .accessibilityHint(note ?? "")
    }
}

/// The look of a button on cards for words of any length: as high as they need.
struct BlockStyle: ButtonStyle {
    let kind: PillKind
    var least: CGFloat = 40
    func makeBody(configuration: Configuration) -> some View { Block(configuration: configuration, kind: kind, least: least) }

    private struct Block: View {
        let configuration: ButtonStyleConfiguration
        let kind: PillKind
        let least: CGFloat
        @State private var hover = false
        @Environment(\.isEnabled) private var enabled
        @Environment(\.hold) private var hold
        @Environment(\.onInset) private var onInset
        var body: some View {
            let shape = RoundedRectangle(cornerRadius: Corner.button, style: .continuous)
            let shade = configuration.isPressed ? 0.1 : hover && enabled ? 0.04 : 0
            configuration.label
                .foregroundStyle(kind.fg)
                .frame(minHeight: least)
                .background(shape.fill(kind.bg(onInset: onInset)))
                .overlay(shape.fill(Color.black.opacity(shade)).allowsHitTesting(false))
                .contentShape(shape)
                .onHover { hover = $0; hold?.over($0) }
                .onChange(of: configuration.isPressed) { _, down in if !down { hold?.over(false) } }
                .onDisappear { if hover { hold?.over(false) } }
                .animation(Motion.hover, value: shade)
        }
    }
}

/// How a card is answered: its buttons, what became of the answer (the one pressed turns in place
/// while on its way, then a green tick once the window took it; the others fade. Not taken: red words, the buttons
/// back, shaken once), and the box for one's own words in their place.
struct AnswerButtons: View {
    /// `list`: Home and the mini window's list, with “Later”; `task`: the last card of a conversation, and the mini
    /// window's page of one card, with what else can be picked there.
    enum Place { case list, task }
    let card: Card
    var task: TaskItem? = nil
    var place: Place = .list
    @Binding var parts: PartsAnswer
    let answer: (_ choice: String, _ reason: String?) -> Void
    /// “Later”, or back among what waits.
    var putOff: (() -> Void)? = nil
    @Environment(\.miniType) private var mini
    @State private var fails = 0
    /// Written in place of the buttons: one's own answer, or why a plan goes back.
    @State private var writing: Writing?
    @State private var words = ""
    @FocusState private var focused: Bool
    enum Writing: String { case own, reject }

    private var height: CGFloat { mini ? 36 : 40 }
    private var font: CGFloat { mini ? 13 : 14 }
    private var busy: Bool { card.sending == .sending || card.sending == .slow || card.sending == .delivered }
    private var dead: Bool { card.sending == .expired }
    private var phase: SendPill.Phase? {
        switch card.sending {
        case .sending, .slow: .sending
        case .delivered: .delivered
        default: nil
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            // Not taken yet after 5 seconds: on its way still, not red.
            if card.sending == .slow { note(L("send.slow"), .csSecondary) }
            if card.sending == .unsent {
                // Which window and what clicking again does, not only “Not sent”.
                note(card.sendNote ?? L(card.kind == "merge" ? "merge.unsent" : "send.unsent"), .csRedText)
            }
            if dead { note(L("send.expired"), .csSecondary) }
            if let phase, let a = card.answer, !onButtons(a) {
                // One's own words, a reason: not one of the buttons, so one of its own.
                SendPill(label: CardText.choice(a, card: card), phase: phase, kind: .mild, height: height, font: font)
            }
            if writing != nil, !busy { box } else { buttons.shakeOnFail(fails) }
        }
        .animation(Motion.move, value: card.sending)
        .animation(Motion.move, value: writing)
        .onChange(of: card.sending) { _, now in if now == .unsent || now == .expired { fails += 1 } }
        .onChange(of: card.id, initial: true) { load() }
        .onChange(of: words) { save() }
        .onChange(of: writing) { save() }
    }

    private func note(_ t: String, _ c: Color) -> some View {
        Text(t).font(.system(size: 13, weight: .semibold)).foregroundStyle(c).fixedSize(horizontal: false, vertical: true).transition(.opacity)
    }

    /// The answer is one of the buttons shown (else it was written, and gets one of its own).
    private func onButtons(_ a: String) -> Bool {
        switch card.kind {
        case "question": !card.ticked.isEmpty || (card.options ?? []).contains { $0.id == a }
        case "merge", "release": true
        case "plan": a == "approve"
        default: ["deny", "explain", "allow"].contains(a)
        }
    }

    @ViewBuilder private var buttons: some View {
        switch card.kind {
        case "question" where !card.ticked.isEmpty: tickedButton
        case "question" where card.freeText == true:
            small(L("q.backToWindow"))
        case "question" where card.proposal?.wait == true:
            small(L("proposal.waitNote"))
        case "question": options
        case "plan":
            HStack(spacing: 8) {
                write(L("bar.rejectWrite"), .reject)
                btn("approve", .primary)
            }
            small(L("bar.planSmall"))
        case "merge":
            btn("merge", .primary)
            small(L("merge.after %@", card.mainBranch ?? "main") + "\n" + L("merge.later"))
        case "release":
            btn("release", .primary)
            small(L("bar.releaseSmallN %@ %lld", Fmt.project(card.project ?? task?.project), card.items?.count ?? 0))
        default: permission
        }
    }

    /// Deny · Allow, the main one on the right, with “Later” and “Explain”: all in one row where they fit (the main
    /// window), else two a row.
    @ViewBuilder private var permission: some View {
        let ch = card.choices ?? []
        let explain = ch.contains("explain"), later = place == .list && putOff != nil && card.canPutOff
        let deny = ch.contains("deny"), allow = ch.contains("allow")
        if mini && explain && later {
            twoRows(deny, allow, later, explain)
        } else {
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 8) {
                    if later { laterButton }
                    if place == .task { if deny { btn("deny", .mild) }; if explain { btn("explain", .mild) } }
                    else { if explain { btn("explain", .mild) }; if deny { btn("deny", .mild) } }
                    if allow { btn("allow", .primary) }
                }
                twoRows(deny, allow, later, explain)
            }
        }
        if place == .task, !busy, !dead {
            // What goes on being allowed, for those who read that far: the faintest.
            if ch.contains("allow_always") { btn("allow_always", .mild) }
            if ch.contains("allow_edits") { btn("allow_edits", .mild) }
        }
        if (card.asksRecent ?? 0) >= 3, !busy, !dead {
            // Asked 3 times in 10 minutes (only for a task that asks every time).
            Button(L("card.autoFromNow")) { answer("pause_hour", nil) }.buttonStyle(PillStyle(kind: .mild, height: height, font: font))
            small(L("card.autoFromNowSmall"))
        }
    }

    @ViewBuilder private func twoRows(_ deny: Bool, _ allow: Bool, _ later: Bool, _ explain: Bool) -> some View {
        VStack(spacing: 8) {
            HStack(spacing: 8) { if deny { btn("deny", .mild) }; if allow { btn("allow", .primary) } }
            if later || explain { HStack(spacing: 8) { if later { laterButton }; if explain { btn("explain", .mild) } } }
        }
    }

    /// Two short names side by side, else one under the other; then “Later” and one's own words.
    @ViewBuilder private var options: some View {
        let opts = card.options ?? []
        // “Do at your computer”'s one “Got it” is a quiet one, not the solid orange (as on the phone).
        let lead = card.atComputer != nil ? -1 : CardText.lead(opts)
        if opts.count == 2, opts.allSatisfy({ ($0.description ?? "").isEmpty }) {
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 8) { ForEach(Array(opts.enumerated()), id: \.element.id) { i, o in option(o, i == lead) } }
                VStack(spacing: 8) { ForEach(Array(opts.enumerated()), id: \.element.id) { i, o in option(o, i == lead) } }
            }
        } else {
            VStack(spacing: 8) { ForEach(Array(opts.enumerated()), id: \.element.id) { i, o in option(o, i == lead) } }
        }
        if card.proposal != nil {
            // Three answers only: no “Write my own”; what “Start” does and what leaving it does.
            if !busy, !dead, place == .list, putOff != nil, card.canPutOff { laterButton.frame(maxWidth: mini ? 80 : 110) }
            small(L("proposal.note"))
        } else if card.atComputer == nil, !busy, !dead {
            // (“Do at your computer”: “Got it” and nothing else; why it is for the computer is above it.)
            HStack(spacing: 8) {
                if place == .list, putOff != nil, card.canPutOff { laterButton.frame(maxWidth: mini ? 80 : 110) }
                write(L("q.own"), .own, icon: "square.and.pencil")
            }
        }
        if card.saves { small(L("closing.app.commitNote")) }
    }

    @ViewBuilder private func option(_ o: QuestionOption, _ lead: Bool) -> some View {
        if let phase, card.answer == o.id {
            SendPill(label: CardText.recommended(o.label).label, phase: phase, kind: lead ? .primary : .soft, height: height, font: font)
        } else {
            AnswerOption(option: o, lead: lead, height: height) { answer(o.id, nil) }
                .disabled(busy || dead).opacity(busy || dead ? 0.45 : 1)
        }
    }

    /// Ticked answers go together.
    @ViewBuilder private var tickedButton: some View {
        let qs = card.ticked, left = qs.count - parts.answered(qs)
        if let phase {
            SendPill(label: qs.count > 1 ? L("bar.answersN %lld", qs.count) : CardText.choice(card.answer ?? "", card: card), phase: phase, kind: .primary, height: height, font: font)
        } else {
            Button(left == 0 || qs.count == 1 ? L("bar.sendParts") : L("bar.partsLeft %lld", left)) { sendTicked() }
                .buttonStyle(PillStyle(kind: left == 0 ? .primary : .disabled, height: height, font: font))
                .disabled(left > 0)
        }
    }

    private func sendTicked() { if let c = card.choice(parts) { answer(c, nil) } }

    @ViewBuilder private func btn(_ id: String, _ kind: PillKind) -> some View {
        let label = CardText.choice(id, card: card)
        if let phase, card.answer == id {
            SendPill(label: label, phase: phase, kind: kind, height: height, font: font)
        } else {
            Button(label) { answer(id, nil) }
                .buttonStyle(PillStyle(kind: dead ? .disabled : kind, height: height, font: font))
                .disabled(busy || dead).opacity(busy ? 0.45 : 1)
                .focusable()
        }
    }

    private var laterButton: some View {
        Button(L(card.later ? "btn.back" : "today.later")) { putOff?() }
            .buttonStyle(PillStyle(kind: .mild, height: height, font: font)).disabled(busy || dead).opacity(busy ? 0.45 : 1)
            .help(L(card.later ? "decide.back" : "decide.later"))
    }

    private func write(_ label: String, _ w: Writing, icon: String? = nil) -> some View {
        Button { writing = w; focused = true } label: {
            if let icon { Label(label, systemImage: icon) } else { Text(label) }
        }
        .buttonStyle(PillStyle(kind: .mild, height: height, font: font)).disabled(busy || dead).opacity(busy ? 0.45 : 1)
    }

    /// Only what nobody would dare to click without.
    private func small(_ t: String) -> some View {
        Text(t).font(.system(size: 12)).foregroundStyle(Color.csSecondary).lineSpacing(1.5)
            .frame(maxWidth: .infinity, alignment: .leading).fixedSize(horizontal: false, vertical: true)
    }

    /// One's own answer or the reason for sending a plan back: the box says what to write; for an
    /// answer the options it replaces stay in sight.
    private var box: some View {
        VStack(alignment: .leading, spacing: 8) {
            if writing == .own, let opts = card.options, !opts.isEmpty {
                Text(Fmt.noOrphan(L("bar.ownWas %@", opts.map { CardText.recommended($0.label).label }.joined(separator: " / "))))
                    .font(.system(size: 12)).foregroundStyle(Color.csSecondary).lineLimit(2)
            }
            WriteArea(text: $words, label: L(writing == .own ? "bar.ownPlaceholder" : "bar.rejectPlaceholder"), hint: L(writing == .own ? "bar.ownPlaceholder" : "bar.rejectPlaceholder"), focused: $focused, send: { send() },
                      escape: { writing = nil }, id: "bar.words")
                .modifier(WriteInset())
            HStack(spacing: 8) {
                Button(L("bar.cancel")) { writing = nil }.buttonStyle(PillStyle(kind: .mild, height: height, font: font))
                Button(L("bar.send")) { send() }.buttonStyle(PillStyle(kind: blank ? .disabled : .primary, height: height, font: font)).disabled(blank)
            }
        }
    }

    private var blank: Bool { words.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }

    private func send() {
        guard !blank, let w = writing else { return }
        let t = words.trimmingCharacters(in: .whitespacesAndNewlines)
        if w == .own { answer(CardText.ownWords(t), nil) } else { answer("reject", t) }
        writing = nil
        words = ""
    }

    /// Words written halfway stay until they are sent, in both windows alike.
    private func save() {
        Drafts.shared.card[card.id] = writing == nil || words.isEmpty ? nil : (words, writing!.rawValue)
    }

    private func load() {
        let d = Drafts.shared.card[card.id]
        // There from the start, not opening.
        var still = Transaction()
        still.disablesAnimations = true
        withTransaction(still) {
            writing = d.flatMap { Writing(rawValue: $0.mode) } ?? (Arg.has("-CouchShipReject") ? .reject : Arg.has("-CouchShipOwnWords") ? .own : nil)   // screenshots
            words = d?.text ?? ""
        }
    }
}

// MARK: - one in a list

/// A card answered somewhere else a moment ago: one grey line, gone after 5 s.
struct GoneLine: View {
    let card: Card
    let task: TaskItem?
    var body: some View {
        let t = CardText.title(card, task: task)
        ClosedLine(text: Fmt.flat(card.sending == .phone ? L("send.onPhone %@", t) : L("send.onPc %@", t)))
    }
}

/// A permission card answered here and taken: one line “{title}  Allowed” for a moment before the next card takes its
/// place.
struct HandedLine: View {
    let card: Card
    let task: TaskItem?
    var body: some View {
        let t = CardText.title(card, task: task), a = card.answer ?? "allow", allowed = a.hasPrefix("allow")
        ClosedLine(text: allowed ? Fmt.flat(L("card.allowedLine %@", t)) : t + "  " + CardText.choice(a, card: card), done: allowed)
    }
}

private struct ClosedLine: View {
    let text: String
    /// With a tick in front; nil: no mark.
    var done: Bool? = nil
    @Environment(\.miniType) private var mini
    var body: some View {
        HStack(spacing: 8) {
            if let done { Image(systemName: done ? "checkmark.circle" : "xmark.circle").font(.system(size: 15)).foregroundStyle(done ? Color.csRunText : Color.csSecondary) }
            Text(text).font(.system(size: 13)).foregroundStyle(Color.csSecondary).lineLimit(2)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, mini ? 14 : 16).padding(.vertical, 12)
        .cardBox()
        .transition(Motion.appear)
    }
}

/// A card that is not open: which project and when, the window's title (not bold since 2026-12-09),
/// what it needs of you in amber; the yellow dot at its top right. A click opens it here, or its page.
struct CardRow: View {
    let card: Card
    let task: TaskItem?
    /// Gone to with ↑↓, or shown in the terminals.
    var picked = false
    let action: () -> Void
    var body: some View {
        let head = CardText.head(card, task: task)
        Button(action: action) {
            ListRow(project: task?.project ?? card.project, time: Fmt.corner(task?.startedAt), dot: .need, pinned: task?.pinned == true, title: head.title, line: head.need, from: task)
                .cardBox(fill: picked ? .csPicked : .csCard)
                .hoverable()
        }
        .buttonStyle(.plain)
        .opacity(card.sending == .expired ? 0.55 : 1)
    }
}

/// The head of an open card: as a row reads, its title a size bigger; the yellow dot at its top right. A click opens the task.
struct OpenHead: View {
    let project: String?
    let time: String?
    let title: String
    /// What it asks of you, the amber line (“Needs you · Allow”).
    var need: String? = nil
    /// A pinned task: a small pin to the left of the time.
    var pinned = false
    let open: (() -> Void)?
    /// Split off from another task: “Split off from “…”” under the head.
    var from: TaskItem? = nil
    @Environment(\.miniType) private var mini
    var body: some View {
        VStack(alignment: .leading, spacing: 3) {
            if let open { Button(action: open) { head.contentShape(Rectangle()) }.buttonStyle(.plain) } else { head }
            if let from { FromLine(task: from) }
        }
    }
    private var head: some View {
        // A dot of the same colour in front of “Needs you  Allow” (it used to be at the top right, right of the time)
        ItemHead(project: project, title: title, titleSize: mini ? 15 : 17, titleLines: 8,
                 line: need.map { StateLine(tag: $0, tone: .wait).styled }, lineLines: 1, lineDot: .need, lineTint: .csOrangeText) {
            HStack(spacing: 6) {
                if pinned { PinGlyph().padding(.trailing, -2) }
                if let time { StartedText(at: time) }
            }
            .frame(minHeight: 15)
        }
        .combinedA11y()
    }
}

/// The card that is open, the one thing to do on the page.
struct OpenCard: View {
    let card: Card
    let task: TaskItem?
    let answer: (_ choice: String, _ reason: String?) -> Void
    /// A click on the head opens the task; nil in the mini window, where clicking a card's blank
    /// part does nothing.
    var openTask: (() -> Void)? = nil
    /// “Later”, or back among what waits.
    var putOff: (() -> Void)? = nil
    /// For cards that must be opened to answer (several questions, multi-select, a plan, a release, large changes): where “Answer” goes.
    /// Given it, such a card writes what it asks when spread out, with “Later” and the solid orange “Answer” below.
    var go: (() -> Void)? = nil
    @State private var parts = PartsAnswer()
    @Environment(\.miniType) private var mini

    var body: some View {
        // project → window title (boldest) → what it asks of you (amber) → the matter asked (normal weight) → the original content and buttons
        let head = CardText.head(card, task: task)
        // The matter asked: for several questions the first one, not “Answer N questions: task name” (the task name is above)
        let full = card.kind == "question" && (card.parts.count > 1 || card.freeText == true) ? CardText.asks(card) ?? "" : CardText.title(card, task: task)
        // When the task is not recognised the boldest is already the first sentence of the matter itself; below only the second half follows
        let asked = task?.title.nonEmpty != nil ? (full == head.title ? nil : full.nonEmpty) : CardText.split(full).rest
        VStack(alignment: .leading, spacing: 11) {
            OpenHead(project: task?.project ?? card.project, time: Fmt.corner(task?.startedAt), title: head.title, need: head.need.tag, pinned: task?.pinned == true, open: openTask, from: task)
            if let go, card.goesIn {
                goLines
                goButtons(go)
            } else {
                if let asked {
                    Text(asked).font(.system(size: mini ? 13 : 14)).lineSpacing(2).foregroundStyle(Color.csText).fixedSize(horizontal: false, vertical: true)
                }
                what
                AnswerButtons(card: card, task: task, parts: $parts, answer: answer, putOff: putOff)
            }
        }
        .padding(.horizontal, mini ? 14 : 16).padding(.top, mini ? 12 : 14).padding(.bottom, mini ? 14 : 16)
        .cardBox()
        .opacity(card.sending == .expired ? 0.55 : 1)
        .modifier(KeptParts(card: card.id, parts: $parts))
    }

    /// What is asked, one question per line, cut off when it does not fit (hover for the whole sentence); more than 3 questions: “N more questions”.
    @ViewBuilder private var goLines: some View {
        let l = CardText.goLines(card, task: task)
        if !l.rows.isEmpty {
            VStack(alignment: .leading, spacing: 4) {
                ForEach(Array(l.rows.enumerated()), id: \.offset) { _, q in
                    Text(q).foregroundStyle(Color.csText).lineLimit(1).truncationMode(.tail).help(q)
                }
                if l.more > 0 { Text(L("home.moreParts %lld", l.more)).foregroundStyle(Color.csSecondary) }
            }
            .font(.system(size: mini ? 13 : 14))
            .frame(maxWidth: .infinity, alignment: .leading)
        }
    }

    /// “Later” and the solid orange “Answer” (for a plan “View plan”, for a release “See what ships”; a release cannot be put off).
    private func goButtons(_ go: @escaping () -> Void) -> some View {
        let height: CGFloat = mini ? 36 : 40, font: CGFloat = mini ? 13 : 14
        return HStack(spacing: 8) {
            if let putOff, card.canPutOff {
                Button(L("today.later"), action: putOff).buttonStyle(PillStyle(kind: .mild, height: height, font: font)).help(L("decide.later"))
            }
            Button(CardText.goButton(card), action: go).buttonStyle(PillStyle(kind: .primary, height: height, font: font))
        }
    }

    @ViewBuilder private var what: some View {
        if card.kind == "permission" {
            // Two steps and more are written, one is the title already.
            if let e = card.explain, e.steps.count > 1 {
                Text(e.steps.map(StepText.of).enumerated().map { "\($0.offset + 1).\u{00A0}\($0.element)" }.joined(separator: "  ")
                     + ((e.more ?? 0) > 0 ? "  " + L("explain.more %lld", e.more!) : ""))
                    .font(.system(size: 13)).lineSpacing(2).foregroundStyle(Color.csBody).fixedSize(horizontal: false, vertical: true)
            }
            switch card.permKind {
            case "run": Effect(impact: CardText.impact(card), command: card.command)
            case "edit":
                if let l = Fmt.lines(add: card.add, del: card.del) { Text(l).font(.system(size: 13)).foregroundStyle(Color.csSecondary) }
                if let d = card.diff, !d.isEmpty { DiffBlock(lines: d) }
            case "web": Effect(impact: nil, command: card.url)
            default: if let p = card.params { Effect(impact: nil, command: p) }
            }
        } else if let a = card.atComputer {
            // “Do at your computer”: why it cannot be done on the phone, small, under what to do.
            if let why = a.why?.nonEmpty { WhyLine(text: why) }
        } else if let p = card.proposal {
            if p.wait == true, let t = p.title.nonEmpty {
                Text(t).font(.system(size: 13)).foregroundStyle(Color.csSecondary).fixedSize(horizontal: false, vertical: true)
            }
            if let prompt = p.prompt.nonEmpty { PromptFold(text: prompt) }
        } else if card.closing == true, let r = card.text, !r.isEmpty {
            // “Claude is asking”: the round's summary in three lines at most, whole in the task.
            Text(MD.plain(r)).font(.system(size: 13)).lineSpacing(1.5).foregroundStyle(Color.csSecondary)
                .lineLimit(3).truncationMode(.tail).fixedSize(horizontal: false, vertical: true)
        }
    }
}

/// “{N} put off” under what waits: a quiet line, the cards under it once opened, each opened on
/// its own, answered there or put back. Not counted anywhere.
struct LaterBlock: View {
    let items: [Waiting]
    let tasks: [String: TaskItem]
    let now: Date
    let store: StateStore
    let answer: (_ card: Card, _ choice: String, _ reason: String?) -> Void
    /// The full text of one that cannot be answered on the card.
    let openCard: (Card) -> Void
    @State private var open = Arg.has("-CouchShipLater")
    @State private var opened: Set<String> = []
    /// Just ignored: a line with “Undo” in its place for a few seconds (2026-12-05).
    @State private var ignored: [Ignored] = []
    struct Ignored: Identifiable, Equatable { let id: String; let window: Bool; let title: String; let at: Int }
    /// One line of the open list: a thing put off, or the “Ignored” line left where one was.
    enum Line: Identifiable {
        case item(Waiting), gone(Ignored)
        var id: String { switch self { case .item(let w): w.id; case .gone(let g): "ignored-\(g.id)" } }
        var isGone: Bool { if case .gone = self { true } else { false } }
    }
    private var lines: [Line] {
        var r = items.filter { i in !ignored.contains { $0.id == i.id } }.map(Line.item)
        for g in ignored.sorted(by: { $0.at < $1.at }) { r.insert(.gone(g), at: min(g.at, r.count)) }
        return r
    }

    var body: some View {
        // Always placed (2026-12-05): the last one ignored leaves its “Undo” line here for a moment.
        if !items.isEmpty {
            QuietLine(text: L("decide.laterRow %lld", items.count), open: open) { withAnimation(Motion.move) { open.toggle() } }
        }
        let shown = open ? lines : ignored.map(Line.gone)
        ForEach(Array(shown.enumerated()), id: \.element.id) { k, line in
            // Its place among those not ignored: the “Ignored” line stays there.
            let at = shown[..<k].filter { !$0.isGone }.count
            switch line {
            case .gone(let g):
                HStack(spacing: 8) {
                    Text(Fmt.flat(L("decide.ignoredLine %@", g.title))).font(.system(size: 13)).foregroundStyle(Color.csSecondary)
                        .lineLimit(2).fixedSize(horizontal: false, vertical: true)
                    Spacer(minLength: 8)
                    Button(L("today.undo")) { withAnimation(Motion.move) { ignored.removeAll { $0.id == g.id } }; undos[g.id]?(false) }
                        .buttonStyle(PillStyle(kind: .soft, height: 28, font: 13, hPad: 12)).fixedSize()
                }
                .padding(.horizontal, 12).frame(minHeight: 36)
                .transition(Motion.appear)
            case .item(let i):
                Group {
                    switch i {
                    case .card(let c):
                        let back = { store.act(["type": "cardLater", "card_id": c.id, "later": false]) }
                        let drop = { ignore(Ignored(id: i.id, window: false, title: c.title ?? c.question ?? tasks[c.taskId]?.name ?? "", at: at)) { store.act(["type": "cardIgnore", "card_id": c.id, "ignored": $0]) } }
                        if c.answerHere == true, opened.contains(c.id) || !c.isOpen {
                            OpenCard(card: c, task: tasks[c.taskId], answer: { answer(c, $0, $1) }, openTask: { openCard(c) }, putOff: back)
                                .contextMenu { Button(L("decide.back"), action: back); Button(L("decide.ignore"), action: drop) }
                        } else {
                            CardRow(card: c, task: tasks[c.taskId]) {
                                if c.answerHere == true { withAnimation(Motion.move) { _ = opened.insert(c.id) } } else { openCard(c) }
                            }
                            .contextMenu { Button(L("decide.back"), action: back); Button(L("decide.ignore"), action: drop) }
                        }
                    case .person(let p):
                        // Put off: back among what waits (a new round brings it back by itself).
                        let back = { withAnimation(Motion.move) { PersonLater.put(p, false) } }
                        PersonCardView(store: store, card: p, open: opened.contains(i.id), toggle: { withAnimation(Motion.move) { _ = opened.insert(i.id) } }, go: back)
                            .contextMenu { Button(L("decide.back"), action: back) }
                    case .window(let t):
                        InWindowCard(task: t, now: now, store: store, open: opened.contains(i.id)) { withAnimation(Motion.move) { _ = opened.insert(i.id) } }
                            .contextMenu {
                                Button(L("decide.ignore")) {
                                    ignore(Ignored(id: i.id, window: true, title: t.inWindow?.asked ?? t.name, at: at)) { store.act(["type": "windowAct", "task_id": t.id, "action": $0 ? "ignore" : "unignore"]) }
                                }
                            }
                    }
                }
                .transition(Motion.appear)
            }
        }
    }

    @State private var undos: [String: (Bool) -> Void] = [:]

    /// “Ignore”: only out of the list, nothing said to the
    /// window, which goes on waiting; answered on the task's page all the same.
    private func ignore(_ g: Ignored, _ send: @escaping (Bool) -> Void) {
        send(true)
        undos[g.id] = send
        withAnimation(Motion.move) { ignored.append(g) }
        DispatchQueue.main.asyncAfter(deadline: .now() + Motion.undo) { withAnimation(Motion.removal) { ignored.removeAll { $0.id == g.id } } }
    }
}

// MARK: - a task done

/// What a task did (what was done is the point), all of it: each save's line, without them
/// what Claude said last, then which files changed.
struct MergeBody: View {
    let card: Card
    /// To the changes.
    var openDiff: (() -> Void)? = nil

    var body: some View {
        let list = card.doneList
        let names = (card.fileNames ?? []).map { ($0 as NSString).lastPathComponent }
        VStack(alignment: .leading, spacing: 10) {
            if !list.isEmpty {
                VStack(alignment: .leading, spacing: 5) {
                    ForEach(Array(list.enumerated()), id: \.offset) { _, x in
                        HStack(alignment: .firstTextBaseline, spacing: 7) {
                            Text(verbatim: "•").foregroundStyle(Color.csSecondary)
                            Text(verbatim: x).fixedSize(horizontal: false, vertical: true).textSelection(.enabled)
                        }
                    }
                }
                .font(.system(size: 14)).lineSpacing(2)
            } else if let w = card.lastSaid {
                Markdown(text: w, size: 14)
            }
            if let n = card.files, n > 0 {
                let t = names.isEmpty ? L("merge.filesN %lld", n) : L("merge.files %lld %@", n, names.joined(separator: L("merge.sep")))
                if let openDiff {
                    Button(action: openDiff) { Text(t).multilineTextAlignment(.leading).frame(maxWidth: .infinity, alignment: .leading).contentShape(Rectangle()) }
                        .buttonStyle(.plain).font(.system(size: 13)).foregroundStyle(Color.csSecondary).help(L("detail.seeChanges"))
                } else {
                    Text(t).font(.system(size: 13)).foregroundStyle(Color.csSecondary).fixedSize(horizontal: false, vertical: true)
                }
            }
        }
    }
}

/// “Details”, folded by default: what Claude said last (when the card face shows what was done
/// instead), the exact words CouchShip says to the window.
struct MergeDetails: View {
    let card: Card
    var body: some View {
        let words = card.doneList.isEmpty ? nil : card.lastSaid
        if words != nil || card.say != nil {
            DetailsFold {
                if let w = words {
                    VStack(alignment: .leading, spacing: 3) {
                        Text(L("merge.lastSaid")).fontWeight(.semibold)
                        Text(MD.plain(w)).lineSpacing(2).textSelection(.enabled)
                    }
                }
                if let say = card.say { Text(L("merge.says %@", say)).textSelection(.enabled) }
            }
        }
    }
}

/// What only the curious need, behind “Details”.
struct DetailsFold<Content: View>: View {
    @ViewBuilder let content: () -> Content
    @State private var open = false
    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Button { withAnimation(Motion.move) { open.toggle() } } label: {
                HStack(spacing: 4) {
                    Text(L("merge.details")).font(.system(size: 12, weight: .medium))
                    Image(systemName: open ? "chevron.up" : "chevron.down").font(.system(size: 8, weight: .semibold)).accessibilityHidden(true)
                }
                .foregroundStyle(Color.csSecondary).contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            if open {
                VStack(alignment: .leading, spacing: 7) { content() }
                    .font(.system(size: 12)).foregroundStyle(Color.csSecondary).fixedSize(horizontal: false, vertical: true)
            }
        }
    }
}

// MARK: - waiting in its own window

/// A task waiting on the person in its window's own dialog that can't be answered from here (on the
/// phone `InWindowCard.tsx`): what it asks, why not here and where that window is, “Open that window” / “Later” / “Stop it” (a
/// background window waiting 30 minutes or more). In a list one line until opened; in its conversation the last card.
struct InWindowCard: View {
    let task: TaskItem
    let now: Date
    let store: StateStore
    /// In a list: open, or three lines that `toggle` opens.
    var open = true
    var picked = false
    /// The last card of its conversation: the task's name is above, there is no “Later”.
    var inTask = false
    /// A click on the head opens the task (the main window).
    var openTask: (() -> Void)? = nil
    var toggle: () -> Void = {}
    @State private var sent: (action: String, id: String, at: Date)?
    @State private var confirmStop = false
    /// It worked: the green tick on that button for a moment.
    @State private var doneAt: Date?
    /// Each time a button did not work: it shakes once.
    @State private var fails = 0
    @Environment(\.miniType) private var mini

    private var font: CGFloat { mini ? 13 : 14 }
    private var height: CGFloat { mini ? 36 : 40 }

    var body: some View {
        let i = task.inWindow
        let asks = i?.asks, allow = i?.waitsFor == "permission"
        // project → window title (boldest) → what it asks of you (amber); a yellow dot at the top right.
        let need = task.windowNeed
        if !open, sent == nil {
            Button(action: toggle) {
                ListRow(project: task.project, time: Fmt.corner(task.startedAt), dot: .need, pinned: task.pinned, title: task.title, line: need, from: task)
                    .cardBox(fill: picked ? .csPicked : .csCard)
                    .hoverable()
            }
            .buttonStyle(.plain)
        } else {
            VStack(alignment: .leading, spacing: 11) {
                if inTask {
                    VStack(alignment: .leading, spacing: 4) {
                        KindLine(text: L(allow ? "wait.allow" : "wait.reply"))
                        if let asks { Text(asks).font(.system(size: 16, weight: .bold)).fixedSize(horizontal: false, vertical: true).textSelection(.enabled) }
                    }
                } else {
                    OpenHead(project: task.project, time: Fmt.corner(task.startedAt), title: task.title, need: need.tag, pinned: task.pinned, open: openTask, from: task)
                    // The matter asked follows right under the amber line, normal weight; how CouchShip spoke for you is in “Details”
                    if let asks {
                        Text(asks).font(.system(size: mini ? 13 : 14)).lineSpacing(2).foregroundStyle(Color.csText).fixedSize(horizontal: false, vertical: true)
                    }
                }
                bodyOf(i, asks: asks)
            }
            .environment(\.onInset, inTask)
            .padding(.horizontal, mini ? 14 : inTask ? 18 : 16).padding(.top, mini ? 12 : 14).padding(.bottom, mini ? 14 : 16)
            .frame(maxWidth: .infinity, alignment: .leading)
            .cardBox(radius: inTask ? 18 : 20, fill: inTask ? .csInset : .csCard)
            .animation(Motion.move, value: outcome)
            .onChange(of: outcome) { _, o in
                switch o {
                case nil: break
                case "applied":
                    doneAt = Date()
                    Task {
                        try? await Task.sleep(for: .seconds(Motion.delivered))
                        withAnimation(Motion.move) { doneAt = nil }
                    }
                case "not_waiting": break
                default: fails += 1
                }
            }
            .onChange(of: feedback?.bad == true) { _, bad in if bad && outcome == nil { fails += 1 } }
            .confirmationDialog(L("inWindow.stopTitle %@", task.title), isPresented: $confirmStop) {
                Button(L("inWindow.stopConfirm"), role: .destructive) { act("stop") }
                Button(L("inWindow.cancel"), role: .cancel) {}
            } message: {
                Text(L("inWindow.stopNote"))
            }
        }
    }

    @ViewBuilder private func bodyOf(_ i: InWindowInfo?, asks: String?) -> some View {
        // Which task this is, in the person's own words, where nothing is known of what it asks.
        if asks == nil, !inTask, let a = task.asked {
            Text(L("inWindow.yourWords %@", a)).font(.system(size: 13)).foregroundStyle(Color.csBody).lineLimit(2).fixedSize(horizontal: false, vertical: true)
        }
        // What it asks is known, but CouchShip is not in that window now: what there is to pick, to think about on the way.
        if let opts = i?.card?.options, i?.card?.ticked.isEmpty == true, !opts.isEmpty {
            VStack(alignment: .leading, spacing: 4) {
                ForEach(Array(opts.enumerated()), id: \.element.id) { n, o in
                    HStack(alignment: .firstTextBaseline, spacing: 6) {
                        Text("\(n + 1).").monospacedDigit().foregroundStyle(Color.csSecondary)
                        Text("\(Text(CardText.recommended(o.label).label))\(Text(verbatim: o.description.map { "  " + $0 } ?? "").foregroundStyle(Color.csSecondary))")
                    }
                    .font(.system(size: 13)).fixedSize(horizontal: false, vertical: true)
                }
            }
        }
        let command = i?.command ?? i?.card?.command
        if i?.impact != nil || command != nil { Effect(impact: i?.impact.map(CardText.known), command: command, lines: 1) }
        // One small sentence: why not here, and where.
        if i?.canAllow != true {
            Text(Fmt.sentences([i?.cant ?? L("inWindow.onlyThere"), i?.whereLine(task) ?? L("inWindow.whereTerm"), i?.canOpen == true ? nil : i?.findLine(task)]))
                .font(.system(size: 13)).foregroundStyle(Color.csSecondary).lineSpacing(1.5).fixedSize(horizontal: false, vertical: true)
        }
        if let note = feedback {
            Text(note.text).font(.system(size: 13, weight: .semibold)).foregroundStyle(note.bad ? Color.csRedText : Color.csRunText)
                .fixedSize(horizontal: false, vertical: true)
        }
        let canStop = (i?.canStop ?? false) && Wait.minutes(from: i?.since ?? task.lastActivity, now: now) >= 30
        let main = i?.canAllow == true || i?.canOpen == true
        // The main one on the right; alone on its row where the others are two (or their words do not fit).
        if mini && canStop && main && !inTask {
            VStack(spacing: 8) { mainButton(i); HStack(spacing: 8) { others(canStop) } }
        } else {
            ViewThatFits(in: .horizontal) {
                // Side by side as long as the longest title is whole in its share.
                HStack(spacing: 8) { Group { others(canStop); mainButton(i) }.frame(minWidth: share(i)) }
                VStack(spacing: 8) { mainButton(i); HStack(spacing: 8) { others(canStop) } }
            }
        }
        if let i, i.canAllow || i.saidKind != nil || i.waitsFor == "permission" {
            DetailsFold {
                if i.saidKind != nil { Text(i.what(task)) }
                if let does = i.allowDoes { Text(does) }
                if i.canAllow { Text(L("inWindow.allowNote")) }
                if let not = i.ifNot { Text(not) }
                Text(i.whyLine)
                if i.canOpen || i.canAllow { Text(i.findLine(task)).textSelection(.enabled) }
                // “Allow here” is the main button: the way to its window is here.
                if i.canAllow && i.canOpen {
                    button("open", L(i.place == "background" ? "inWindow.btnOpenBg" : "inWindow.btnOpen"), kind: .mild) { openIt() }.fixedSize()
                }
            }
        }
    }

    @ViewBuilder private func others(_ canStop: Bool) -> some View {
        if !inTask {
            let put = task.inWindow?.later == true ? "unlater" : "later"
            button(put, L(put == "later" ? "today.later" : "btn.back"), kind: .mild) { act(put) }.help(L(put == "later" ? "inWindow.laterNote" : "decide.back"))
        }
        if canStop { button("stop", L("inWindow.btnStop"), kind: .mild) { confirmStop = true }.help(L("inWindow.stopNote")) }
    }

    @ViewBuilder private func mainButton(_ i: InWindowInfo?) -> some View {
        if let t = mainTitle(i) {
            // “Allow here”: stopped, brought back, the same step allowed once.
            if i?.canAllow == true { button("allow", t, kind: .primary) { act("allow") } } else { button("open", t, kind: .primary) { openIt() } }
        }
    }
    private func mainTitle(_ i: InWindowInfo?) -> String? {
        if i?.canAllow == true { return L("inWindow.btnAllow") }
        // A background one has no window: it opens in a terminal.
        return i?.canOpen == true ? L(i?.place == "background" ? "inWindow.btnOpenBg" : "inWindow.btnOpen") : nil
    }
    /// What the main button, the longest, needs in one line.
    private func share(_ i: InWindowInfo?) -> CGFloat {
        mainTitle(i).map { ($0 as NSString).size(withAttributes: [.font: NSFont.systemFont(ofSize: font, weight: .bold)]).width + 12 } ?? 0
    }

    /// Open in a terminal of the person's own: to that one, not a second one like it.
    private func openIt() { Terminals.shared.go(task.id) { act("open") } }

    /// The one pressed turns in place till the core says how it went, a green tick for a moment when it worked; the
    /// others fade meanwhile.
    @ViewBuilder private func button(_ action: String, _ title: String, kind: PillKind, _ tap: @escaping () -> Void) -> some View {
        if sent?.action == action, busy {
            SendPill(label: title, phase: .sending, kind: kind, height: height, font: font, sendingText: action == "open" ? L("inWindow.opening") : nil)
        } else if sent?.action == action, doneAt != nil {
            SendPill(label: title, phase: .delivered, kind: kind, height: height, font: font, doneText: action == "open" ? L("inWindow.openedShort") : nil)
        } else {
            Button(title, action: tap)
                .buttonStyle(PillStyle(kind: kind, height: height, font: font))
                .disabled(busy).opacity(busy ? 0.45 : 1)
                .shakeOnFail(sent?.action == action ? fails : 0)
        }
    }

    /// The core's answer to the last button, by its `msg_id`.
    private var outcome: String? { sent.flatMap { Said.outcome(of: $0.id, in: store.ui) } }
    private var busy: Bool { sent != nil && outcome == nil && now.timeIntervalSince(sent?.at ?? now) < 20 }
    /// What came of it, a few seconds long.
    private var feedback: (text: String, bad: Bool)? {
        guard let sent else { return nil }
        let age = now.timeIntervalSince(sent.at)
        switch outcome {
        case nil: return age >= 20 ? (L("inWindow.failed %@", L("inWindow.noAnswer")), true) : nil
        case "applied": return sent.action == "open" && age < 6 ? (L("inWindow.opened"), false) : nil
        case "not_waiting": return (L("inWindow.notWaiting"), false)
        default:
            let why = store.ui.results.array.first { $0["req_msg_id"].string == sent.id }?["message"].string
            return (L("inWindow.failed %@", why ?? L("inWindow.noAnswer")), true)
        }
    }

    private func act(_ action: String) {
        let body = try? JSONSerialization.data(withJSONObject: ["type": "windowAct", "task_id": task.id, "action": action])
        Task {
            let r = try? await store.client.action(json: body ?? Data())
            sent = (action, (r?["msg_id"] as? String) ?? UUID().uuidString, Date())
        }
    }
}

/// The first line of a task's last card: which kind of thing it is, in orange.
struct KindLine: View {
    let text: String
    var body: some View {
        Text(text).font(.system(size: 12, weight: .semibold)).foregroundStyle(Color.csOrangeText).fixedSize(horizontal: false, vertical: true)
    }
}

// MARK: - ticking answers

/// Answers to several questions asked at once (2026-11-30: the card used to keep only the first and
/// send you back to the window), by question: the options picked, or one's own words.
struct PartsAnswer: Equatable {
    var picks: [Int: Set<String>] = [:]
    var words: [Int: String] = [:]
    var writing: Set<Int> = []

    /// One question's answer in the core's words (an id, ids joined by commas, `text:…`), or nil.
    func part(_ i: Int, _ q: QuestionPart) -> String? {
        if writing.contains(i) {
            let w = (words[i] ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            return w.isEmpty ? nil : CardText.ownWords(w)
        }
        let ids = q.options.map(\.id).filter { picks[i, default: []].contains($0) }
        return ids.isEmpty ? nil : ids.joined(separator: ",")
    }

    func answered(_ qs: [QuestionPart]) -> Int { qs.indices.filter { part($0, qs[$0]) != nil }.count }

    /// `parts:` and a JSON list with one answer for each question; nil until every one has one.
    func choice(_ qs: [QuestionPart]) -> String? {
        let a = qs.indices.compactMap { part($0, qs[$0]) }
        guard a.count == qs.count, let d = try? JSONSerialization.data(withJSONObject: a),
              let s = String(data: d, encoding: .utf8) else { return nil }
        return "parts:" + s
    }

    /// The answers of a `parts:` choice.
    static func decode(_ choice: String) -> [String]? {
        guard choice.hasPrefix("parts:"), let d = choice.dropFirst(6).data(using: .utf8) else { return nil }
        return try? JSONDecoder().decode([String].self, from: d)
    }

    mutating func pick(_ i: Int, _ id: String, multi: Bool) {
        writing.remove(i)
        if !multi { picks[i] = [id] }
        else if picks[i, default: []].contains(id) { picks[i]?.remove(id) }
        else { picks[i, default: []].insert(id) }
    }

    mutating func toggleWriting(_ i: Int) {
        if writing.contains(i) { writing.remove(i) } else { writing.insert(i) }
    }
}

/// Ticked answers stay with their card until they are sent.
struct KeptParts: ViewModifier {
    let card: String?
    @Binding var parts: PartsAnswer
    func body(content: Content) -> some View {
        content
            .onChange(of: card, initial: true) { _, c in parts = c.flatMap { Drafts.shared.parts[$0] } ?? PartsAnswer() }
            .onChange(of: parts) { _, p in if let card { Drafts.shared.parts[card] = p == PartsAnswer() ? nil : p } }
    }
}

/// Several questions asked at once, or one that takes several answers: each with its options and a row for one's own
/// words, sent together with the button under them.
struct PartsBody: View {
    let questions: [QuestionPart]
    @Binding var parts: PartsAnswer
    /// Return in an answer box: sends, once every question has an answer (main-free-text).
    var submit: () -> Void = {}

    var body: some View {
        VStack(alignment: .leading, spacing: 18) {
            ForEach(Array(questions.enumerated()), id: \.offset) { i, q in
                VStack(alignment: .leading, spacing: 8) {
                    // Which one of how many, so a page opened at any of them says there are others.
                    if questions.count > 1 {
                        Text(L("q.partOf %lld %lld", i + 1, questions.count)).font(.system(size: 13, weight: .semibold)).foregroundStyle(Color.csOrangeText)
                        Text(q.question).font(.system(size: 16, weight: .bold)).fixedSize(horizontal: false, vertical: true)
                    }
                    // Said wherever several can be ticked, alone too: the squares alone don't always tell (2026-12-10).
                    if q.multi == true { Text(L("q.pickSeveral")).font(.system(size: 13)).foregroundStyle(Color.csSecondary) }
                    ForEach(q.options) { o in
                        let on = !parts.writing.contains(i) && parts.picks[i, default: []].contains(o.id)
                        TickRow(title: CardText.recommended(o.label).label, note: o.description, on: on, many: q.multi == true) { parts.pick(i, o.id, multi: q.multi == true) }
                    }
                    TickRow(title: L("q.ownRow"), note: nil, on: parts.writing.contains(i), many: q.multi == true) { parts.toggleWriting(i) }
                    if parts.writing.contains(i) {
                        OwnPart(text: Binding(get: { parts.words[i] ?? "" }, set: { parts.words[i] = $0 }), submit: submit)
                    }
                }
            }
        }
    }
}

/// An answer to tick: the faintest block, a shade deeper once ticked. Square where several can be (round
/// ones read as pick one).
struct TickRow: View {
    let title: String
    let note: String?
    let on: Bool
    let many: Bool
    let action: () -> Void
    var body: some View {
        Button(action: action) {
            HStack(alignment: .firstTextBaseline, spacing: 10) {
                Image(systemName: many ? (on ? "checkmark.square.fill" : "square") : (on ? "checkmark.circle.fill" : "circle"))
                    .font(.system(size: 15)).foregroundStyle(on ? Color.csOrangeText : Color.csSecondary)
                VStack(alignment: .leading, spacing: 2) {
                    Text(title).font(.system(size: 14, weight: .semibold)).fixedSize(horizontal: false, vertical: true)
                    if let note, !note.isEmpty {
                        Text(note).font(.system(size: 13)).lineSpacing(1.5).foregroundStyle(Color.csBody).fixedSize(horizontal: false, vertical: true)
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            .padding(.horizontal, 13).padding(.vertical, 9)
        }
        .buttonStyle(BlockStyle(kind: on ? .soft : .mild))
        .accessibilityLabel(title)
        .accessibilityAddTraits(on ? .isSelected : [])
    }
}

/// One of several questions answered in one's own words.
private struct OwnPart: View {
    @Binding var text: String
    let submit: () -> Void
    @FocusState private var focused: Bool
    var body: some View {
        WriteArea(text: $text, label: L("q.ownPlaceholder"), hint: L("q.ownPlaceholder"), focused: $focused, send: submit, id: "part.words")
            .modifier(WriteInset())
            .onAppear { if text.isEmpty { focused = true } }
    }
}

/// “Do at your computer”'s small line: why the step is for the computer.
struct WhyLine: View {
    let text: String
    var body: some View {
        Text(text).font(.system(size: 13)).lineSpacing(1.5).foregroundStyle(Color.csSecondary).fixedSize(horizontal: false, vertical: true)
    }
}

/// “Suggested new task”'s task description: folded until clicked, then in full, selectable.
struct PromptFold: View {
    let text: String
    @State private var open = false

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Button { withAnimation(Motion.move) { open.toggle() } } label: {
                Label(L(open ? "proposal.hide" : "proposal.show"), systemImage: open ? "chevron.down" : "chevron.right")
                    .font(.system(size: 13, weight: .semibold))
            }
            .buttonStyle(.plain).foregroundStyle(Color.csOrangeText)
            if open {
                Text(MD.plain(text)).font(.system(size: 13)).lineSpacing(1.5).foregroundStyle(Color.csBody)
                    .textSelection(.enabled).fixedSize(horizontal: false, vertical: true)
            }
        }
    }
}

// MARK: - a contact's card on Home and in the menu-bar window

/// Three lines when closed: the person's picture and “{name} · {project}” with the time, the matter's title, the amber
/// “Needs you · {what}” and a grey line after it. Opened in place: what it is about, then “Later” and the solid button that
/// goes there (only a request to be a contact is answered on the card: “Deny”“Agree”).
struct PersonCardView: View {
    let store: StateStore
    let card: PersonCard
    var open = false
    var picked = false
    let toggle: () -> Void
    let go: () -> Void
    var putOff: (() -> Void)? = nil
    @Environment(\.miniType) private var mini

    var body: some View {
        let p = PeopleState(store.people).person(card.peer)
        VStack(alignment: .leading, spacing: open ? 10 : 4) {
            Button(action: toggle) {
                VStack(alignment: .leading, spacing: 4) {
                    HStack(spacing: 8) {
                        PeopleFace(path: p?.face, name: card.name, email: p?.email, size: open ? 24 : 20)
                        Text(AskText.dot([card.name, card.web ? PT("home.ask.web") : AskText.short(card.project)]))
                            .font(.system(size: open ? 14 : 13, weight: open ? .semibold : .regular)).foregroundStyle(open ? Color.csText : Color.csSecondary).lineLimit(1)
                        Spacer(minLength: 6)
                        if let t = Fmt.corner(Date(timeIntervalSince1970: card.since / 1000)) { StartedText(at: t) }
                    }
                    Text(card.title).font(.system(size: open ? (mini ? 15 : 17) : 15, weight: .semibold)).lineLimit(open ? 4 : 1)
                        .fixedSize(horizontal: false, vertical: true)
                    HStack(alignment: .firstTextBaseline, spacing: 6) {
                        Circle().fill(Color.csOrangeText).frame(width: 6, height: 6).alignmentGuide(.firstTextBaseline) { $0[.bottom] - 1 }
                        StateLine(tag: card.need, tone: .wait, text: open ? nil : card.gray).styled.font(.system(size: 13)).lineLimit(1)
                    }
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            if open {
                VStack(alignment: .leading, spacing: 4) {
                    if !card.head.isEmpty { Text(card.head).font(.system(size: 14, weight: .medium)).fixedSize(horizontal: false, vertical: true) }
                    ForEach(Array(card.lines.enumerated()), id: \.offset) { _, l in
                        Text(l).font(.system(size: 13)).foregroundStyle(Color.csSecondary).fixedSize(horizontal: false, vertical: true)
                    }
                    ForEach(Array(card.list.enumerated()), id: \.offset) { i, l in
                        HStack(alignment: .firstTextBaseline, spacing: 6) {
                            Text("\(i + 1)").font(.system(size: 12)).foregroundStyle(Color.csFaint)
                            Text(l).font(.system(size: 13)).fixedSize(horizontal: false, vertical: true)
                        }
                    }
                }
                HStack(spacing: 8) {
                    if card.kind == "contact" {
                        Button(PT("home.ask.decline")) { answer(false) }.buttonStyle(PillStyle(kind: .white, height: mini ? 34 : 38, font: 14)).frame(maxWidth: .infinity)
                        Button(PT("home.ask.agree")) { answer(true) }.buttonStyle(PillStyle(kind: .primary, height: mini ? 34 : 38, font: 14)).frame(maxWidth: .infinity)
                    } else {
                        if let putOff { Button(L("decide.later"), action: putOff).buttonStyle(PillStyle(kind: .white, height: mini ? 34 : 38, font: 14)).fixedSize() }
                        Button(card.go, action: go).buttonStyle(PillStyle(kind: .primary, height: mini ? 34 : 38, font: 14)).frame(maxWidth: .infinity)
                    }
                }
            }
        }
        .padding(mini ? 12 : 14)
        .cardBox(fill: picked && !open ? .csPicked : .csCard)
        .accessibilityIdentifier("person.card")
    }

    private func answer(_ yes: Bool) {
        if let id = card.requestId { store.act(["type": "people.request", "id": id, "yes": yes]) }
    }
}
