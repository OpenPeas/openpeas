// “Activity”: who did what to which task, newest first, by day;
// what was said for you stands out. The right shows the picked record's task in full.
//Each record says the project first, then the task in bold, then what was done
// and from where; the one shown on the right is lit and scrolled to.

import SwiftUI

struct LogPage: View {
    let store: StateStore
    let route: MainRoute
    @State private var picked: Int?
    /// A record's task open over the list.
    @State private var over: String?

    var body: some View {
        let l = LogData(store.ui.main["page"].string == "log" && store.ui.main["only"].isNull ? store.ui.main : .null)
        let devices = PairingState(store.ui.setup).devices
        let shown = l.items.first(where: { $0.id == picked })
        LeftDetail(open: over != nil, task: over, back: { over = nil }) {
        HStack(alignment: .top, spacing: 10) {
            ScrollViewReader { proxy in
                ScrollView {
                    VStack(alignment: .leading, spacing: 10) {
                        Text(L("rail.log")).font(.system(size: 20, weight: .bold)).padding(.horizontal, 6).padding(.top, 8)
                        if l.items.isEmpty {
                            VStack(alignment: .leading, spacing: 4) {
                                Text(L("log.empty")).font(.system(size: 15, weight: .bold))
                                Text(L("log.emptySmall")).font(.system(size: 13)).foregroundStyle(Color.csBody).fixedSize(horizontal: false, vertical: true)
                            }
                            .padding(16).frame(maxWidth: .infinity, alignment: .leading).cardBox()
                        }
                        ForEach(days(l), id: \.0) { day, items in
                            Text(day).font(.system(size: 13, weight: .semibold)).foregroundStyle(Color.csSecondary).padding(.horizontal, 6).padding(.top, 4)
                            VStack(spacing: 0) {
                                ForEach(items) { i in
                                    VStack(spacing: 0) {
                                        row(i, l, devices, on: shown?.id == i.id)
                                        if shown?.id == i.id { more(i) }
                                    }
                                    .background(shown?.id == i.id ? Color.csPicked : .clear).id(i.id)
                                    if i.id != items.last?.id { Rectangle().fill(Color.csLine).frame(height: 1).padding(.leading, 93) }
                                }
                            }
                            .cardBox().clipShape(RoundedRectangle(cornerRadius: 20, style: .continuous))
                        }
                    }
                    .padding(.bottom, 10)
                }
                .onChange(of: picked) { _, p in if let p { withAnimation(Motion.move) { proxy.scrollTo(p) } } }
            }
        }
        } detail: {
            if let over { TaskDetailView(store: store, taskId: over, card: nil,
                                              openUsage: { route.openUsage(over) }, openBackground: { route.openBackground($0) },
                                              // Any task can be talked to once opened, while the computer still has it.
                                              bottom: store.view([.tasks]).mini.tasks.contains { $0.id == over } ? AnyView(Composer(store: store, taskId: over)) : nil,
                                              page: "log").id(over) }
        }
        .task(id: MainRefresh.shared.tick) { store.act(["type": "requestLog"]) }
    }

    /// Under the record clicked: its task, when it is not in a terminal on the right.
    @ViewBuilder private func more(_ i: LogItem) -> some View {
        if let t = i.taskId, !Terminals.shared.has(t) {
            HStack(spacing: 8) {
                if store.ui.mini.tasks.contains(where: { $0.id == t }) {
                    Button(L("log.openTask")) { over = t }.buttonStyle(PillStyle(kind: .mild, height: 32, font: 13, hPad: 13)).fixedSize()
                } else {
                    Text(L("log.taskGone")).font(.system(size: 12)).foregroundStyle(Color.csSecondary)
                }
                Spacer(minLength: 0)
            }
            .padding(.leading, 93).padding(.trailing, 12).padding(.bottom, 12)
            .transition(.opacity)
        }
    }

    private func pick(_ i: LogItem) {
        withAnimation(Motion.move) { picked = picked == i.id ? nil : i.id }
        if picked != nil, let t = i.taskId { TerminalDock.shared.open(t) }
    }

    private func days(_ l: LogData) -> [(String, [LogItem])] {
        var out: [(String, [LogItem])] = []
        for i in l.items {
            let d = i.at.map(Fmt.day) ?? "—"
            if out.last?.0 == d { out[out.count - 1].1.append(i) } else { out.append((d, [i])) }
        }
        return out
    }

    /// One record: the time on the left (one way of writing the part of the day); then
    /// the task's project, the task in bold (a new task: what it was asked to do), what was done and
    /// from where; what was said, in a light grey bubble (not the orange of “Selected”); what an
    /// answered request was about, when the core sends it.
    private func row(_ i: LogItem, _ l: LogData, _ devices: [Device], on: Bool) -> some View {
        let task = i.taskId.flatMap { t in store.ui.mini.tasks.first { $0.id == t } }
        let said = i.kind == "say"
        let isNew = i.kind == "new"
        let title = isNew ? (i.text ?? i.taskName ?? "") : (i.taskName ?? task?.title ?? L("log.kind." + i.kind))
        // A device's name is not split: 「iPhone 15 Pro」 goes to the next line whole.
        // My clone did it, no device.
        let by = i.kind == "clone" ? "" : l.deviceName(i, devices: devices)
        let what = Fmt.flat([doneLine(i), by.replacingOccurrences(of: " ", with: "\u{00a0}")].filter { !$0.isEmpty }.joined(separator: "  "))
        return Button { pick(i) } label: {
            HStack(alignment: .top, spacing: 12) {
                Text(i.at.map(TimeText.column) ?? "").font(.system(size: 12)).foregroundStyle(Color.csSecondary)
                    .lineLimit(1).fixedSize().frame(width: 66, alignment: .leading)   // “12:46 AM” whole
                    .padding(.top, 1)
                VStack(alignment: .leading, spacing: 6) {
                    ItemHead(project: task?.project, title: title, titleSize: 14, line: Text(what))
                    if said, let t = i.text, !t.isEmpty {
                        Text(t).font(.system(size: 13))
                            .padding(10)
                            .background(RoundedRectangle(cornerRadius: 12).fill(Color.csInset))
                            .fixedSize(horizontal: false, vertical: true)
                    } else if let a = i.about, i.kind != "clone" {
                        Text(a).font(.system(size: 13)).foregroundStyle(Color.csText)
                            .lineLimit(on ? nil : 3).fixedSize(horizontal: false, vertical: true)
                    }
                }
                Spacer(minLength: 0)
            }
            .padding(.horizontal, 15).padding(.vertical, 11)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }

    /// “Answered a request: allowed”“Changed permission: ask every time → auto (routine)”“Sent the window a message”“Started a task”.
    private func doneLine(_ i: LogItem) -> String {
        // What my clone did is a sentence already (“Declined Wang Yi: agreeing to lend money for you”), under “Your clone”.
        if i.kind == "clone" { return i.text ?? "" }
        let kind = L("log.kind." + i.kind)
        // “Auto-allow  Read-only”: the command itself is on the task's page.
        guard let t = i.text, !t.isEmpty, !["say", "new", "auto_read", "merge", "release"].contains(i.kind) else { return kind }
        if i.kind == "tier" {
            // from which level to which, when the core says where it was before.
            let to = Self.choiceWord(i.kind, t)
            let change = i.from.map { L("log.tierFrom %@ %@", Self.choiceWord("tier", $0), to) } ?? L("log.tierTo %@", to)
            return kind + L("log.colon") + change
        }
        return kind + L("log.colon") + Self.choiceWord(i.kind, t)
    }

    static func choiceWord(_ kind: String, _ t: String) -> String {
        // 「allow git diff」: the word in front is ours.
        if kind == "rule_add", let m = t.wholeMatch(of: /(allow|deny) ([\s\S]+)/) { return choiceWord("", String(m.1)) + " " + m.2 }
        // Records from before 12-04 only have an option's id (the core now keeps its words).
        if kind == "answer" {
            if let m = t.wholeMatch(of: /o(\d+)/) { return L("log.option %lld", Int(m.1) ?? 0) }
            if t.hasPrefix("parts:[") { return L("log.parts") }
            if t.hasPrefix("text:") { return String(t.dropFirst(5)) }
        }
        return switch (kind, t) {
        case (_, "allow"): L("btn.allow")
        case (_, "deny"): L("btn.deny")
        case (_, "allow_always"): L("btn.allowAlways")
        case (_, "allow_edits"): L("btn.allowEdits")
        case (_, "explain"): L("explain.log")
        case (_, "approve"): L("btn.approve")
        case (_, "reject"): L("btn.reject")
        case ("tier", "ask"): L("tier.ask")
        case ("tier", "auto"): L("tier.auto")
        case ("tier", "official"): L("tier.official")
        default: t
        }
    }
}
