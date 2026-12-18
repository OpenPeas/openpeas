import SwiftUI

/// One of Claude Code's own slash commands (`computer.commands`): the person's Claude Code
/// lists them, read by the app's helper with no settings file read, so the built-in ones only.
struct SlashCommand: Decodable, Equatable, Sendable {
    var name: String
    var aliases: [String] = []
    enum CodingKeys: String, CodingKey { case name, aliases }
    init(name: String, aliases: [String] = []) { self.name = name; self.aliases = aliases }
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        name = try c.decode(String.self, forKey: .name)
        aliases = (try? c.decode([String].self, forKey: .aliases)) ?? []
    }
}

/// The list over the message box while "/" and a command's name are typed (the phone's
/// slashCommands.ts does the same): names or aliases that start with what was typed first, then names that hold
/// it; within each, the ones with our own line (`slashDescribed`, in its order), then Claude Code's order. At most
/// `rows` shown, no scrolling inside, and a line saying how many more.
enum Slash {
    static let rows = 6

    /// The name being typed: the box holds "/" and no space yet; nil otherwise.
    static func typing(_ text: String) -> String? {
        guard text.hasPrefix("/"), !text.contains(where: \.isWhitespace) else { return nil }
        return String(text.dropFirst()).lowercased()
    }

    struct Row: Equatable { var name: String; var described: Bool }

    static func matches(_ text: String, _ commands: [SlashCommand]?, max: Int = rows) -> (rows: [Row], more: Int)? {
        guard let q = typing(text), let commands, !commands.isEmpty else { return nil }
        func rank(_ c: SlashCommand) -> Int {
            if ([c.name] + c.aliases).contains(where: { $0.lowercased().hasPrefix(q) }) { return 0 }
            if !q.isEmpty, c.name.lowercased().contains(q) { return 1 }
            return -1
        }
        let hits = commands.enumerated()
            .map { (c: $0.element, r: rank($0.element), o: slashDescribed.firstIndex(of: $0.element.name) ?? slashDescribed.count + $0.offset) }
            .filter { $0.r >= 0 }
            .sorted { ($0.r, $0.o) < ($1.r, $1.o) }
        guard !hits.isEmpty else { return nil }
        return (hits.prefix(max).map { Row(name: $0.c.name, described: slashDescribed.contains($0.c.name)) }, Swift.max(0, hits.count - max))
    }

    /// Picked: written into the box with a space after, to be finished and sent; never sent at once.
    static func fill(_ name: String) -> String { "/\(name) " }
}

/// The list itself: "/Name" and, for the common ones, our own line under it; a click writes it into the box.
struct SlashList: View {
    let rows: [Slash.Row]
    let more: Int
    let pick: (String) -> Void
    @State private var hover: String?

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            ForEach(rows, id: \.name) { r in
                Button { pick(r.name) } label: {
                    VStack(alignment: .leading, spacing: 1) {
                        Text("/" + r.name).font(.system(size: 13, weight: .semibold)).foregroundStyle(Color.csText).lineLimit(1)
                        if r.described {
                            Text(L("slashCmd." + r.name)).font(.system(size: 12)).foregroundStyle(Color.csSecondary)
                                .lineLimit(2).fixedSize(horizontal: false, vertical: true)
                        }
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.horizontal, 8).padding(.vertical, 5)
                    .background(hover == r.name ? Color.csPicked : .clear, in: RoundedRectangle(cornerRadius: 6, style: .continuous))
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .onHover { hover = $0 ? r.name : (hover == r.name ? nil : hover) }
                .accessibilityLabel(r.described ? "/\(r.name), \(L("slashCmd." + r.name))" : "/\(r.name)")
            }
            if more > 0 {
                Text(L("slash.more %lld", more)).font(.system(size: 12)).foregroundStyle(Color.csFaint)
                    .padding(.horizontal, 8).padding(.top, 4)
            }
            Divider().padding(.top, 6)
        }
    }
}
