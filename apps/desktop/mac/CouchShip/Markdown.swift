// Claude's words are text with marks in it (**bold**, `code`, - lists, [a name](an address)…): shown as they are
// meant, the marks and the addresses not seen. Which marks count, and how,
// is the phone's `ui/md.ts` with its tests, rule for rule, so that a sentence looks the same on both; what is not
// recognised stays plain text.

import AppKit
import SwiftUI

enum MD {
    struct Span: Equatable {
        var text: String
        var bold = false
        var italic = false
        var code = false
        /// A web address; anything else a name leads to (a file, a session) is only its name.
        var href: String? = nil
    }
    enum Block: Equatable {
        case p([Span])
        case h(Int, [Span])
        case li(depth: Int, mark: String, [Span])
        case quote([Span])
        /// The fence's word for what it is in (` ```bash `), kept for “Run”.
        case code(String, lang: String? = nil)
        case table(head: [[Span]], rows: [[[Span]]])
        case hr
    }

    /// `NSRegularExpression`, not Swift's own: it looks back (macOS 14). `\w` is written out, it is only for Latin letters.
    private struct RX: @unchecked Sendable {
        let r: NSRegularExpression
        init(_ p: String) { r = try! NSRegularExpression(pattern: p) }
        func test(_ s: String) -> Bool { r.firstMatch(in: s, range: NSRange(s.startIndex..., in: s)) != nil }
        func match(_ s: String) -> (range: Range<String.Index>, groups: [String?])? {
            guard let m = r.firstMatch(in: s, range: NSRange(s.startIndex..., in: s)), let whole = Range(m.range, in: s) else { return nil }
            return (whole, (0..<m.numberOfRanges).map { Range(m.range(at: $0), in: s).map { String(s[$0]) } })
        }
        func replace(_ s: String, _ with: String) -> String {
            r.stringByReplacingMatches(in: s, range: NSRange(s.startIndex..., in: s), withTemplate: with)
        }
    }

    private static let inlineRX = RX(#"(`+)([\s\S]+?)\1(?!`)|\*\*(?=\S)([\s\S]*?\S)\*\*|__(?=\S)([\s\S]*?\S)__(?![A-Za-z0-9_])|(?<![A-Za-z0-9_*])\*(?=[^\s*])([^*\n]*?[^\s*])\*(?![A-Za-z0-9_*])|!?\[([^\]\n]+)\]\((<[^>\n]*>|[^()\s]*(?:\([^()\s]*\)[^()\s]*)*)(?:\s+"[^"]*")?\)"#)
    private static let escaped = RX(#"\\([\\`*_{}\[\]()#+\-.!|>~])"#)
    private static let spaced = RX(#"^ (.*) $"#)
    private static let web = RX(#"^(?i:https?)://"#)

    /// Bold, italic, code and links in a line.
    static func inline(_ text: String, on: Span = Span(text: "")) -> [Span] {
        var out: [Span] = []
        func push(_ t: String, _ change: (inout Span) -> Void = { _ in }) {
            guard !t.isEmpty else { return }
            var s = on
            s.text = t
            change(&s)
            out.append(s)
        }
        func with(_ change: (inout Span) -> Void) -> Span {
            var s = on
            change(&s)
            return s
        }
        var rest = text
        while let m = inlineRX.match(rest) {
            push(escaped.replace(String(rest[..<m.range.lowerBound]), "$1"))
            let g = m.groups
            if let code = g[2] { push(spaced.replace(code, "$1")) { $0.code = true } }
            else if let b = g[3] ?? g[4] { out += inline(b, on: with { $0.bold = true }) }
            else if let i = g[5] { out += inline(i, on: with { $0.italic = true }) }
            else {
                let url = (g[7] ?? "").trimmingCharacters(in: CharacterSet(charactersIn: "<>"))
                out += inline(g[6] ?? "", on: web.test(url) ? with { $0.href = url } : on)
            }
            rest = String(rest[m.range.upperBound...])
        }
        push(escaped.replace(rest, "$1"))
        return out
    }

    private static func cells(_ line: String) -> [[Span]] {
        var parts: [String] = [], cur = "", code = false
        let c = Array(line)
        var i = 0
        while i < c.count {
            if c[i] == "\\", i + 1 < c.count, c[i + 1] == "|" { cur += "|"; i += 1 }
            else if c[i] == "|", !code { parts.append(cur); cur = "" }
            else {
                if c[i] == "`" { code.toggle() }
                cur.append(c[i])
            }
            i += 1
        }
        parts.append(cur)
        if blank(parts[0]) { parts.removeFirst() }
        if let l = parts.last, blank(l) { parts.removeLast() }
        return parts.map { inline($0.trimmingCharacters(in: .whitespaces)) }
    }

    private static let rule = RX(#"^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$"#)
    private static let list = RX(#"^(\s*)([-*+•]|[0-9]{1,3}[.)、])\s+(.*)$"#)
    private static let fence = RX(#"^\s*(`{3,}|~{3,})\s*([^\s`]*)"#)
    private static let heading = RX(#"^\s{0,3}(#{1,6})\s+(.*?)\s*#*$"#)
    private static let line = RX(#"^\s{0,3}([-*_])(\s*\1){2,}\s*$"#)
    private static let quoted = RX(#"^\s{0,3}>\s?(.*)$"#)
    private static let further = RX(#"^\s{2,}\S"#)
    private static let box = RX(#"^\[([ xX])\]\s+"#)

    private static func blank(_ s: String) -> Bool { s.allSatisfy(\.isWhitespace) }
    private static func trimEnd(_ s: String) -> String {
        var s = s[...]
        while s.last?.isWhitespace == true { s.removeLast() }
        return String(s)
    }

    static func parse(_ src: String) -> [Block] {
        let lines = src.replacingOccurrences(of: "\r\n", with: "\n").replacingOccurrences(of: "\r", with: "\n")
            .replacingOccurrences(of: "\t", with: "    ").components(separatedBy: "\n")
        var out: [Block] = []
        var para: [String] = []
        func flush() {
            if !para.isEmpty { out.append(.p(inline(para.joined(separator: "\n")))) }
            para = []
        }
        var i = 0
        while i < lines.count {
            defer { i += 1 }
            let l = trimEnd(lines[i])
            if let m = fence.match(l), let f = m.groups[1] {
                flush()
                let lang = m.groups[2].flatMap { $0.isEmpty ? nil : $0 }
                var body: [String] = []
                i += 1
                while i < lines.count, !lines[i].trimmingCharacters(in: .whitespaces).hasPrefix(f) { body.append(trimEnd(lines[i])); i += 1 }
                if body.contains(where: { !blank($0) }) { out.append(.code(body.joined(separator: "\n").trimmingCharacters(in: .newlines), lang: lang)) }
                continue
            }
            if l.isEmpty { flush(); continue }
            if let h = heading.match(l) {
                flush()
                out.append(.h(h.groups[1]!.count, inline(h.groups[2] ?? "")))
                continue
            }
            if line.test(l) { flush(); out.append(.hr); continue }
            if l.contains("|"), i + 1 < lines.count, lines[i + 1].contains("-"), rule.test(lines[i + 1]) {
                let head = cells(l)
                if head.count > 1 || l.trimmingCharacters(in: .whitespaces).hasPrefix("|") {
                    flush()
                    var rows: [[[Span]]] = []
                    i += 2
                    while i < lines.count, lines[i].contains("|") { rows.append(cells(lines[i])); i += 1 }
                    i -= 1
                    out.append(.table(head: head, rows: rows))
                    continue
                }
            }
            if let li = list.match(l) {
                flush()
                // The next line, set in further, goes on with this item.
                var body = li.groups[3] ?? ""
                while i + 1 < lines.count, further.test(lines[i + 1]), !list.test(lines[i + 1]), !fence.test(lines[i + 1]) {
                    i += 1
                    body += "\n" + lines[i].trimmingCharacters(in: .whitespaces)
                }
                if let t = box.match(body) { body = String(body[t.range.upperBound...]) }
                let mark = li.groups[2]!
                out.append(.li(depth: min(3, li.groups[1]!.count / 2), mark: mark.first!.isNumber ? String(mark.dropLast()) + "." : "•", inline(body)))
                continue
            }
            if let q = quoted.match(l) {
                flush()
                var body = [q.groups[1] ?? ""]
                while i + 1 < lines.count, let n = quoted.match(lines[i + 1]) { i += 1; body.append(trimEnd(n.groups[1] ?? "")) }
                out.append(.quote(inline(body.joined(separator: "\n").trimmingCharacters(in: .whitespacesAndNewlines))))
                continue
            }
            para.append(l.trimmingCharacters(in: .whitespaces))
        }
        flush()
        return out
    }

    private final class Parsed { let blocks: [Block]; init(_ b: [Block]) { blocks = b } }
    nonisolated(unsafe) private static let kept: NSCache<NSString, Parsed> = {
        let c = NSCache<NSString, Parsed>()
        c.countLimit = 400
        return c
    }()
    /// `parse`, remembered: a conversation is drawn again whenever anything in it changes.
    static func blocks(_ src: String) -> [Block] {
        if let p = kept.object(forKey: src as NSString) { return p.blocks }
        let b = parse(src)
        kept.setObject(Parsed(b), forKey: src as NSString)
        return b
    }

    /// Only the words, on one line each: for a summary that is cut after a few lines.
    static func plain(_ text: String) -> String {
        func words(_ s: [Span]) -> String { s.map(\.text).joined() }
        return blocks(text).compactMap { b in
            switch b {
            case .p(let s), .h(_, let s), .quote(let s): words(s)
            case .li(_, let mark, let s): mark + " " + words(s)
            case .code(let t, _): t
            case .table(_, let rows): rows.map { $0.map(words).joined(separator: "  ") }.joined(separator: "\n")
            case .hr: nil
            }
        }.joined(separator: "\n")
    }
}

extension MD {
    /// The words as they are on the screen, for “Copy”“Share” under a turn (the phone's
    /// plainText.ts plainOf, the same rules): no marks, a blank line between blocks, the items of a list on lines of their
    /// own with their dot or number, indented by level; code as it is; a table a group for each row, its first cell a
    /// line, the rest “Column  Content”.
    static func copyText(_ text: String) -> String {
        func words(_ s: [Span]) -> String { s.map(\.text).joined() }
        func block(_ b: Block) -> String? {
            switch b {
            case .p(let s), .h(_, let s), .quote(let s): words(s)
            case .li(let depth, let mark, let s): String(repeating: "  ", count: depth) + mark + " " + words(s)
            case .code(let t, _): t
            case .table(let head, let rows):
                rows.map { r in
                    r.enumerated().compactMap { k, c -> String? in
                        guard !c.isEmpty else { return nil }
                        if k > 0, k < head.count, !head[k].isEmpty { return words(head[k]) + "  " + words(c) }
                        return words(c)
                    }.joined(separator: "\n")
                }.filter { !$0.isEmpty }.joined(separator: "\n\n")
            case .hr: nil
            }
        }
        var out = "", prev: Block? = nil
        for b in blocks(text) {
            defer { prev = b }
            guard let s = block(b), !s.isEmpty else { continue }
            if !out.isEmpty {
                if case .li = b, case .li? = prev { out += "\n" } else { out += "\n\n" }
            }
            out += s
        }
        return out
    }
}

/// Claude's words as they are meant. `size` is the size of the type; on a grey card the blocks for code are white.
struct Markdown: View {
    let text: String
    var size: CGFloat = 15
    var color: Color = .csText
    /// What the pointer resting on it says (when it was said).
    var tip: String? = nil
    /// “Run” under a one-line command and “! command”: what runs it in the task's window. Only
    /// Claude's words in a conversation have it; nil, no button.
    var onRun: ((String) -> Void)? = nil
    @Environment(\.onInset) private var onInset

    /// What is set together: a run of paragraphs, headings and list items is one text, so that it can be selected and
    /// copied in one go; code, a table and a quotation are blocks of their own.
    fileprivate enum Part { case prose([MD.Block]), quote([MD.Span]), code(String, String?), table([[MD.Span]], [[[MD.Span]]]), hr }
    private static func parts(_ blocks: [MD.Block]) -> [Part] {
        var out: [Part] = [], run: [MD.Block] = []
        func flush() { if !run.isEmpty { out.append(.prose(run)); run = [] } }
        for b in blocks {
            switch b {
            case .p, .h, .li: run.append(b)
            case .quote(let s): flush(); out.append(.quote(s))
            case .code(let t, let lang): flush(); out.append(.code(t, lang))
            case .table(let h, let r): flush(); out.append(.table(h, r))
            case .hr: flush(); out.append(.hr)
            }
        }
        flush()
        return out
    }

    var body: some View {
        let well: Color = onInset ? .csCard : .csInset
        let parts = Self.parts(MD.blocks(text))
        let runs = onRun == nil ? parts.map { _ in [String]() } : Self.runs(parts)
        VStack(alignment: .leading, spacing: size * 0.8) {
            ForEach(Array(parts.enumerated()), id: \.offset) { i, p in
                switch p {
                case .prose(let b):
                    Prose(blocks: b, size: size, color: color, tip: tip)
                case .quote(let s):
                    HStack(spacing: 10) {
                        Capsule().fill(Color.csDotGray).frame(width: 3)
                        Prose(blocks: [.p(s)], size: size, color: .csSecondary, tip: tip)
                    }
                    .fixedSize(horizontal: false, vertical: true)
                case .code(let t, _): CodeWell(text: t, fill: well, run: runs[i].first, onRun: onRun)
                case .table(let h, let r): TableWell(head: h, rows: r, size: size - 1.5, fill: well)
                case .hr: Rectangle().fill(Color.csDotGray.opacity(0.5)).frame(height: 1).padding(.vertical, 2)
                }
                // “! command” in a sentence, a quotation or a table: the command in full on a row of its own under it, with “Run”.
                if let onRun, !p.isCode {
                    ForEach(runs[i], id: \.self) { c in InlineRun(command: c, fill: well, run: onRun) }
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    /// The “Run” each part shows: its commands less those an earlier part already shows, so one reply
    /// offers each command once, where it first comes, as the phone does (Runnable.commands(in:)).
    private static func runs(_ parts: [Part]) -> [[String]] {
        var seen: [String] = []
        return parts.map { p in
            let mine = p.blocks.flatMap(Runnable.commands(in:)).filter { !seen.contains($0) }
            var out: [String] = []
            for c in mine where !out.contains(c) { out.append(c) }
            seen += out
            return out
        }
    }
}

private extension Markdown.Part {
    var isCode: Bool { if case .code = self { true } else { false } }
    /// The blocks the part was made of.
    var blocks: [MD.Block] {
        switch self {
        case .prose(let b): b
        case .quote(let s): [.quote(s)]
        case .code(let t, let lang): [.code(t, lang: lang)]
        case .table(let h, let r): [.table(head: h, rows: r)]
        case .hr: []
        }
    }
}

/// “Run”: clicked, a tick at once and the command goes to the task's window word for word,
/// with no asking first; what came of it is said under it in the conversation.
private struct RunButton: View {
    let command: String
    let run: (String) -> Void
    @State private var sent = false
    var body: some View {
        Button {
            guard !sent else { return }
            sent = true
            run(command)
        } label: {
            HStack(spacing: 4) {
                Image(systemName: sent ? "checkmark" : "play.fill").font(.system(size: 9.5, weight: .bold))
                Text(L(sent ? "detail.runSentShort" : "detail.run")).font(.system(size: 12, weight: .semibold))
            }
            .foregroundStyle(sent ? Color.csRunText : Color.csOrangeText)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .help(Fmt.flat(L("detail.runLabel %@", command)))
        .accessibilityLabel(Fmt.flat(L("detail.runLabel %@", command)))
    }
}

/// “! command” written inline: the command in full, “Run” at its end.
private struct InlineRun: View {
    let command: String
    let fill: Color
    let run: (String) -> Void
    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 10) {
            Text(verbatim: command).font(.system(size: 12.5, design: .monospaced)).foregroundStyle(Color.csBody).textSelection(.enabled)
                .fixedSize(horizontal: false, vertical: true).frame(maxWidth: .infinity, alignment: .leading)
            RunButton(command: command, run: run)
        }
        .padding(.horizontal, 13).padding(.vertical, 9)
        .background(RoundedRectangle(cornerRadius: 12, style: .continuous).fill(fill))
    }
}

/// Code, whole lines broken where they end; long ones show twelve lines until opened.
private struct CodeWell: View {
    let text: String
    let fill: Color
    /// The one-line command its “Run” runs; nil, no button.
    var run: String? = nil
    var onRun: ((String) -> Void)? = nil
    @State private var all = false
    private static let shown = 12
    var body: some View {
        let lines = text.components(separatedBy: "\n")
        let long = lines.count > Self.shown + 2
        VStack(alignment: .leading, spacing: 8) {
            // The words leave the top right corner to the copy button, so it never covers them.
            Text(verbatim: long && !all ? lines.prefix(Self.shown).joined(separator: "\n") : text)
                .font(.system(size: 12.5, design: .monospaced)).lineSpacing(2).foregroundStyle(Color.csBody).textSelection(.enabled)
                .fixedSize(horizontal: false, vertical: true).frame(maxWidth: .infinity, alignment: .leading)
                .padding(.trailing, 22)
            if long {
                Button(L(all ? "merge.less" : "merge.more")) { withAnimation(Motion.move) { all.toggle() } }
                    .buttonStyle(.plain).font(.system(size: 12, weight: .semibold)).foregroundStyle(Color.csSecondary)
            }
            if let run, let onRun {
                HStack { Spacer(minLength: 0); RunButton(command: run, run: onRun) }
            }
        }
        .padding(.horizontal, 13).padding(.vertical, 11)
        .overlay(alignment: .topTrailing) { CopyCode(text: text).padding(.top, 5).padding(.trailing, 5) }
        .background(RoundedRectangle(cornerRadius: 12, style: .continuous).fill(fill))
    }
}

/// The small copy button at a code block's top right (the phone's `CopyButton`): the whole block word for word, folded or not, and a tick for a second at once, no wheel.
private struct CopyCode: View {
    let text: String
    @State private var done = false
    var body: some View {
        Button {
            NSPasteboard.general.clearContents()
            NSPasteboard.general.setString(text, forType: .string)
            done = true
            Task { @MainActor in
                try? await Task.sleep(for: .seconds(1))
                done = false
            }
        } label: {
            Image(systemName: done ? "checkmark" : "doc.on.doc").font(.system(size: 11.5, weight: .medium))
                .foregroundStyle(Color.csSecondary).frame(width: 24, height: 24).contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .help(L(done ? "detail.codeCopied" : "detail.copyCode"))
        .accessibilityLabel(L(done ? "detail.codeCopied" : "detail.copyCode"))
    }
}

/// A table drawn as one where its columns have room, else a group for each row: its first cell a little heavier, then
/// “Column  Content” a line each, as on the phone.
private struct TableWell: View {
    let head: [[MD.Span]]
    let rows: [[[MD.Span]]]
    let size: CGFloat
    let fill: Color

    private var columns: Int { max(head.count, rows.map(\.count).max() ?? 0) }
    private func cell(_ r: [[MD.Span]], _ k: Int) -> [MD.Span] { k < r.count ? r[k] : [] }

    var body: some View {
        ViewThatFits(in: .horizontal) { grid; groups }
            .padding(.horizontal, 13).padding(.vertical, 3)
            .background(RoundedRectangle(cornerRadius: 12, style: .continuous).fill(fill))
    }

    private var grid: some View {
        TableLayout(columns: columns) {
            ForEach(0..<columns, id: \.self) { k in
                MDWords.text(cell(head, k), size: size).fontWeight(.semibold).foregroundStyle(Color.csSecondary)
            }
            ForEach(0..<rows.count, id: \.self) { j in
                ForEach(0..<columns, id: \.self) { k in
                    MDWords.text(cell(rows[j], k), size: size).foregroundStyle(k == 0 ? Color.csText : Color.csBody)
                }
            }
            ForEach(0..<rows.count, id: \.self) { _ in Rectangle().fill(Color.csDotGray.opacity(0.35)).layoutValue(key: TableLayout.Line.self, value: true) }
        }
        .textSelection(.enabled)
    }

    private var groups: some View {
        VStack(alignment: .leading, spacing: 0) {
            ForEach(0..<rows.count, id: \.self) { j in
                if j > 0 { Rectangle().fill(Color.csDotGray.opacity(0.35)).frame(height: 1) }
                VStack(alignment: .leading, spacing: 3) {
                    ForEach(0..<columns, id: \.self) { k in
                        let c = cell(rows[j], k), h = cell(head, k)
                        if !c.isEmpty {
                            if k == 0 { MDWords.text(c, size: size).fontWeight(.semibold) }
                            else if h.isEmpty { MDWords.text(c, size: size).foregroundStyle(Color.csBody) }
                            else { Text("\(MDWords.text(h, size: size).foregroundStyle(Color.csSecondary))  \(MDWords.text(c, size: size).foregroundStyle(Color.csBody))") }
                        }
                    }
                }
                .fixedSize(horizontal: false, vertical: true)
                .padding(.vertical, 9)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .textSelection(.enabled)
    }
}

/// Cells in columns as wide as their words, at most `cap` each where there is no more room; a line under each row but
/// the last.
private struct TableLayout: Layout {
    struct Line: LayoutValueKey { static let defaultValue = false }
    let columns: Int
    private let gap: CGFloat = 18, pad: CGFloat = 8, cap: CGFloat = 210

    private func widths(_ cells: [LayoutSubview], _ width: CGFloat?) -> [CGFloat] {
        let natural = (0..<columns).map { k in stride(from: k, to: cells.count, by: columns).map { cells[$0].sizeThatFits(.unspecified).width.rounded(.up) }.max() ?? 0 }
        let gaps = gap * CGFloat(max(0, columns - 1))
        var w = natural.map { min($0, cap) }
        guard let width, width.isFinite else { return w }
        // What is left goes to the columns whose words are still broken.
        var left = width - gaps - w.reduce(0, +)
        while left > 1 {
            let open = w.indices.filter { w[$0] < natural[$0] }
            guard !open.isEmpty else { break }
            let share = left / CGFloat(open.count)
            for k in open {
                let add = min(share, natural[k] - w[k])
                w[k] += add
                left -= add
            }
        }
        return w
    }

    private func heights(_ cells: [LayoutSubview], _ w: [CGFloat]) -> [CGFloat] {
        stride(from: 0, to: cells.count, by: max(1, columns)).map { s in
            (0..<columns).map { k in s + k < cells.count ? cells[s + k].sizeThatFits(ProposedViewSize(width: w[k], height: nil)).height : 0 }.max() ?? 0
        }
    }

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let cells = subviews.filter { !$0[Line.self] }
        let w = widths(Array(cells), proposal.width)
        let h = heights(Array(cells), w)
        return CGSize(width: w.reduce(0, +) + gap * CGFloat(max(0, columns - 1)), height: h.reduce(0, +) + pad * 2 * CGFloat(h.count))
    }

    func placeSubviews(in b: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        let cells = Array(subviews.filter { !$0[Line.self] }), lines = Array(subviews.filter { $0[Line.self] })
        let w = widths(cells, b.width), h = heights(cells, w)
        var y = b.minY
        for (r, rowH) in h.enumerated() {
            var x = b.minX
            for k in 0..<columns where r * columns + k < cells.count {
                cells[r * columns + k].place(at: CGPoint(x: x, y: y + pad), proposal: ProposedViewSize(width: w[k], height: rowH))
                x += w[k] + gap
            }
            y += rowH + pad * 2
            if r < lines.count { lines[r].place(at: CGPoint(x: b.minX, y: y - 0.5), proposal: ProposedViewSize(width: b.width, height: r < h.count - 1 ? 1 : 0)) }
        }
    }
}

private enum MDWords {
    static func text(_ spans: [MD.Span], size: CGFloat) -> Text {
        var a = AttributedString()
        for s in spans {
            var x = AttributedString(s.text)
            x.font = s.code ? .system(size: size - 1.5, design: .monospaced) : s.bold ? .system(size: size, weight: .bold) : .system(size: size)
            if s.italic { x.inlinePresentationIntent = .emphasized }
            if let u = s.href.flatMap(URL.init(string:)) { x.link = u; x.foregroundColor = .csOrangeText }
            a.append(x)
        }
        return Text(a)
    }
}

/// Paragraphs, headings and lists as one text, set by the system's own text view: any part of it can be selected and
/// copied, across paragraphs, and is copied as it reads.
private struct Prose: NSViewRepresentable {
    let blocks: [MD.Block]
    let size: CGFloat
    let color: Color
    let tip: String?

    func makeNSView(context: Context) -> ProseView { ProseView.make() }

    func updateNSView(_ v: ProseView, context: Context) {
        v.show(blocks, size: size, color: color)
        if v.toolTip != tip { v.toolTip = tip }
    }

    func sizeThatFits(_ proposal: ProposedViewSize, nsView v: ProseView, context: Context) -> CGSize? {
        v.show(blocks, size: size, color: color)
        return v.fits(proposal.width)
    }
}

final class ProseView: NSTextView {
    private var shown: (blocks: [MD.Block], size: CGFloat, color: Color)?
    private var heights: [CGFloat: CGFloat] = [:]

    static func make() -> ProseView {
        // The older layout, made by hand: the text's height is wanted for any width before it is laid out on screen.
        let store = NSTextStorage(), manager = NSLayoutManager(), box = NSTextContainer(size: NSSize(width: 100, height: CGFloat.greatestFiniteMagnitude))
        store.addLayoutManager(manager)
        manager.addTextContainer(box)
        box.lineFragmentPadding = 0
        box.widthTracksTextView = true
        let v = ProseView(frame: .zero, textContainer: box)
        v.textContainerInset = .zero
        v.drawsBackground = false
        v.isEditable = false
        v.isSelectable = true
        v.isVerticallyResizable = false
        v.isHorizontallyResizable = false
        v.linkTextAttributes = [.foregroundColor: NSColor(Color.csOrangeText), .cursor: NSCursor.pointingHand]
        v.setContentHuggingPriority(.defaultLow, for: .horizontal)
        return v
    }

    func show(_ blocks: [MD.Block], size: CGFloat, color: Color) {
        if let s = shown, s.blocks == blocks, s.size == size, s.color == color { return }
        shown = (blocks, size, color)
        heights = [:]
        textStorage?.setAttributedString(Self.set(blocks, size: size, color: NSColor(color)))
    }

    func fits(_ width: CGFloat?) -> CGSize {
        guard let width, width.isFinite, width > 0 else {
            let s = textStorage?.size() ?? .zero
            return CGSize(width: s.width.rounded(.up), height: s.height.rounded(.up))
        }
        if let h = heights[width] { return CGSize(width: width, height: h) }
        // Measured beside the one on screen, whose width is the view's.
        let box = NSTextContainer(size: NSSize(width: width, height: .greatestFiniteMagnitude)), manager = NSLayoutManager()
        box.lineFragmentPadding = 0
        manager.addTextContainer(box)
        textStorage?.addLayoutManager(manager)
        manager.ensureLayout(for: box)
        let h = manager.usedRect(for: box).height.rounded(.up)
        textStorage?.removeLayoutManager(manager)
        heights[width] = h
        return CGSize(width: width, height: h)
    }

    /// Nothing stays marked once something else is clicked.
    override func resignFirstResponder() -> Bool {
        setSelectedRange(NSRange(location: 0, length: 0))
        return super.resignFirstResponder()
    }

    nonisolated static func set(_ blocks: [MD.Block], size: CGFloat, color: NSColor) -> NSAttributedString {
        let out = NSMutableAttributedString()
        let high = (size * 1.5).rounded()
        for (i, b) in blocks.enumerated() {
            let p = NSMutableParagraphStyle()
            p.minimumLineHeight = high
            p.maximumLineHeight = high
            p.paragraphSpacingBefore = i == 0 ? 0 : gap(blocks[i - 1], b, size)
            var type = size, heavy = false
            var lead = ""
            let spans: [MD.Span]
            switch b {
            case .p(let s), .quote(let s): spans = s
            case .h(let level, let s): spans = s; heavy = true; if level <= 2 { type += 2; p.minimumLineHeight = high + 2; p.maximumLineHeight = high + 2 }
            case .li(let depth, let mark, let s):
                spans = s
                lead = mark + "\t"
                p.firstLineHeadIndent = CGFloat(depth) * size
                // A number as wide as it is (「12.」), a dot a little.
                p.headIndent = p.firstLineHeadIndent + (mark == "•" ? size : max(size * 1.45, (mark as NSString).size(withAttributes: [.font: NSFont.systemFont(ofSize: size)]).width + size * 0.4)).rounded(.up)
                p.tabStops = [NSTextTab(textAlignment: .left, location: p.headIndent)]
                p.defaultTabInterval = size
            case .code, .table, .hr: continue
            }
            if i > 0 { out.append(NSAttributedString(string: "\n", attributes: out.length > 0 ? out.attributes(at: out.length - 1, effectiveRange: nil) : [:])) }
            // Higher lines leave the words at their bottom: lifted to the middle.
            let lift = max(0, (p.minimumLineHeight - type * 1.36) / 2).rounded()
            let base: [NSAttributedString.Key: Any] = [.paragraphStyle: p, .baselineOffset: lift]
            if !lead.isEmpty {
                out.append(NSAttributedString(string: lead, attributes: base.merging([.font: NSFont.monospacedDigitSystemFont(ofSize: size, weight: .regular), .foregroundColor: NSColor(Color.csSecondary)]) { $1 }))
            }
            for s in spans {
                var font = s.code ? NSFont.monospacedSystemFont(ofSize: type - 1.5, weight: heavy || s.bold ? .semibold : .regular)
                    : NSFont.systemFont(ofSize: type, weight: heavy || s.bold ? .bold : .regular)
                if s.italic { font = NSFontManager.shared.convert(font, toHaveTrait: .italicFontMask) }
                var a = base.merging([.font: font, .foregroundColor: color]) { $1 }
                if let u = s.href.flatMap(URL.init(string:)) { a[.link] = u }
                // A line broken inside a paragraph stays in it.
                out.append(NSAttributedString(string: s.text.replacingOccurrences(of: "\n", with: "\u{2028}"), attributes: a))
            }
        }
        return out
    }

    /// Between two blocks: items of a list near each other, more room over a heading.
    private nonisolated static func gap(_ a: MD.Block, _ b: MD.Block, _ size: CGFloat) -> CGFloat {
        switch (a, b) {
        case (_, .h): size * 1.15
        case (.h, _): size * 0.45
        case (.li, .li): size * 0.4
        default: size * 0.75
        }
    }
}
