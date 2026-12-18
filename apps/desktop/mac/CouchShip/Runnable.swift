// Which code in Claude's reply gets "Run", and what it runs (as the official client does, only
// one line): a code block marked as a command (bash, sh, shell, zsh, console…) that is one line once its blank lines
// are gone, or a block or inline code written "! command" (what Claude tells you to type with a "!" on the computer), which
// runs what follows the "!" (with or without a space after it, "!npm test" too). Nothing else in the words is taken for a command. The phone's
// `ui/runnable.ts`, rule for rule; both are held to docs/protocol/samples/runnable/cases.json (RunnableTests).

import Foundation

enum Runnable {
    /// The words a code block is marked with that make it a command.
    static let shell: Set<String> = ["bash", "sh", "shell", "zsh", "console", "shellsession"]

    /// One line of command, or nil: empty or several lines are not.
    static func single(_ text: String) -> String? {
        let t = text.trimmingCharacters(in: .whitespacesAndNewlines)
        return !t.isEmpty && !t.contains("\n") ? t : nil
    }

    /// What follows the "!" of "! command"; nil when it is not written so (`!important`, `!=` neither). Written with no
    /// space, "!npm test", it counts only when a command name is followed by something more: "!ls" alone
    /// reads too much like `!important`, and code (`!isValid && x`) is not one either.
    static func bang(_ text: String) -> String? {
        let t = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard t.hasPrefix("!") else { return nil }
        let rest = t.dropFirst()
        if rest.first?.isWhitespace == true { return single(String(rest)) }
        // A command name (lower case, digits, - _ . /) and something after it, and none of the marks of code: `!isValid && x`,
        // `!done ? a : b` are code's "not".
        guard t.range(of: #"^![a-z0-9._/-]+[ \t]+\S.*$"#, options: .regularExpression) != nil,
              t.range(of: #"&&|\|\||\?|:|==|[()]"#, options: .regularExpression) == nil else { return nil }
        return single(String(rest))
    }

    /// What a code block's "Run" runs, or nil for none.
    static func block(lang: String?, _ text: String) -> String? {
        guard let one = single(text) else { return nil }
        if let b = bang(one) { return b }
        guard shell.contains((lang ?? "").trimmingCharacters(in: .whitespaces).lowercased()) else { return nil }
        // A block shown as a command line often has the "$ " prompt in front.
        var c = one
        if let r = c.range(of: #"^\$\s+"#, options: .regularExpression) { c.removeSubrange(r) }
        return c == "$" || c.isEmpty ? nil : c
    }

    /// What inline code's "Run" runs: only "! command".
    static func inline(_ text: String) -> String? { bang(text) }

    /// The commands inline code in these words asks to run, each once, in order.
    static func inline(in spans: [MD.Span]) -> [String] {
        var out: [String] = []
        for s in spans where s.code { if let c = inline(s.text), !out.contains(c) { out.append(c) } }
        return out
    }

    /// The commands one block offers: a code block's, or the "! command" in the words of a paragraph, heading, list item,
    /// quotation or table (head, then rows).
    static func commands(in b: MD.Block) -> [String] {
        switch b {
        case .code(let t, let lang): return block(lang: lang, t).map { [$0] } ?? []
        case .p(let s), .h(_, let s), .li(_, _, let s), .quote(let s): return inline(in: s)
        case .table(let h, let r): return inline(in: ([h] + r).flatMap { $0.flatMap { $0 } })
        case .hr: return []
        }
    }

    /// Every command a reply offers, each once, where it first comes (the same command in two places gets
    /// one "Run"); the phone's `runnableIn`.
    static func commands(in blocks: [MD.Block]) -> [String] {
        var out: [String] = []
        for b in blocks { for c in commands(in: b) where !out.contains(c) { out.append(c) } }
        return out
    }
}
