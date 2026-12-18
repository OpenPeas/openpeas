import Foundation

/// A model's name as the pages show it when the core gave none (a model newer than the price list, an older core):
/// written from the id itself, by the same rule as the core (`crates/core/src/prices.rs` `name_from_id`) and the phone
/// (`apps/mobile/src/sync/modelName.ts`) — change the three together.
///
/// The Bedrock prefix (`anthropic.`, `us.anthropic.`), a context tag (`[1m]`), a snapshot date (`-20251001`) and a
/// Bedrock version (`-v1:0`) are dropped; then `claude-` goes, the words get a capital and the numbers a dot between
/// them: `claude-fable-5-3` → 「Fable 5.3」, `claude-3-5-sonnet-20241022` → 「Sonnet 3.5」. An id that is not a
/// Claude model's (a gateway's own name) is returned as it is.
enum ModelName {
    static func of(_ model: String) -> String {
        var id = Substring(model)
        if let r = model.range(of: "anthropic.", options: .backwards) { id = model[r.upperBound...] }
        if let tag = id.firstIndex(of: "[") { id = id[..<tag] }
        guard id.hasPrefix("claude-") else { return model }
        var parts = id.dropFirst("claude-".count).split(separator: "-", omittingEmptySubsequences: false).map(String.init)
        let digits = { (s: String) in !s.isEmpty && s.allSatisfy { $0.isASCII && $0.isNumber } }
        if let last = parts.last, last.hasPrefix("v"), last.count > 1, last.dropFirst().allSatisfy({ ($0.isASCII && $0.isNumber) || $0 == ":" }) { parts.removeLast() }
        if let last = parts.last, last.count == 8, digits(last) { parts.removeLast() }
        let sound = !parts.isEmpty && parts.allSatisfy { p in !p.isEmpty && p.allSatisfy { $0.isASCII && ($0.isLetter || $0.isNumber) } }
        guard sound else { return model }
        let words = parts.filter { !digits($0) }.map { $0.prefix(1).uppercased() + $0.dropFirst() }
        let numbers = parts.filter(digits)
        guard !words.isEmpty else { return model }
        return numbers.isEmpty ? words.joined(separator: " ") : words.joined(separator: " ") + " " + numbers.joined(separator: ".")
    }

    /// The core's name when it gave one, else the name written from the id; nil when there is neither.
    static func label(_ label: String?, model: String?) -> String? {
        if let label, !label.isEmpty { return label }
        return model.flatMap { $0.isEmpty ? nil : of($0) }
    }
}
