// “Auto-approve”: the middle column has the
// main switch, the 30-day “Auto-approve log” entry and each project; the right shows the records (undo a
// rule from one) or a project's rules (add from recent commands, remove) and what
// always asks the person.Each record says its project first, commands come in plain
// words first with the raw text grey under them; “Records” is called “Auto-approve log”; “Allow / Deny” throughout.

import SwiftUI

struct AutoPage: View {
    let store: StateStore
    /// It is opened from Settings › Suggestions and records: back there.
    var back: (() -> Void)? = nil
    /// "records" or a project id; a screenshot's `-CouchShipAutoView` from the start, so the page
    /// is taken still, not halfway through changing.
    @State private var view = Arg.value("-CouchShipAutoView") ?? ""
    /// “Add one” open in place (screenshots: `-CouchShipAutoAdd`).
    @State private var adding = Arg.has("-CouchShipAutoAdd")
    @State private var message: String?
    @State private var undo: AutoItem?
    /// “Delete” asks first too.
    @State private var removingRule: AutoRule?

    var body: some View {
        let a = AutoData(store.ui.main["page"].string == "auto" ? store.ui.main : .null)
        ScrollView { middle(a).padding(.bottom, 10) }
        .overlay {
            // Opened in place the question is over the whole column, not inside the row.
            Group {
                if let u = undo { confirm(rule: u.ruleLabel, explain: a.allRules.first { $0.id == u.ruleId }?.explain, id: u.ruleId, removing: false) }
                if let r = removingRule { confirm(rule: r.pattern, explain: r.explain, id: r.id, removing: true) }
            }
        }
        .task(id: MainRefresh.shared.tick) { store.act(["type": "requestAuto"]) }
    }

    @ViewBuilder private func pane(_ a: AutoData) -> some View {
        if view == "records" { records(a) } else { rules(a, view) }
    }

    /// Clicked: opened under its row; clicked again closed.
    private func choose(_ id: String) {
        withAnimation(Motion.move) { view = view == id ? "" : id; adding = false }
    }

    @ViewBuilder private func middle(_ a: AutoData) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            if let back {
                PageBar(title: L("rail.auto"), back: back)
            } else {
                Text(L("rail.auto")).font(.system(size: 20, weight: .bold)).padding(.horizontal, 6).padding(.top, 8)
            }
            Toggle(isOn: Binding(get: { a.enabled }, set: { store.act(["type": "autoSwitch", "enabled": $0]) })) {
                VStack(alignment: .leading, spacing: 3) {
                    Text(L("auto.standard")).font(.system(size: 15, weight: .bold))
                    // what the switch is for, not the title said again.
                    Text(L("auto.standardSmall")).font(.system(size: 12)).foregroundStyle(Color.csSecondary)
                        .fixedSize(horizontal: false, vertical: true)
                    Text(L("auto.today %lld %lld", a.allowedToday, a.deniedToday)).font(.system(size: 12, weight: .semibold)).foregroundStyle(Color.csSecondary)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            .toggleStyle(.switch).tint(Color.csGreen)
            // VoiceOver reads a VStack label as nothing on a switch: name it.
            .accessibilityLabel(L("auto.standard"))
            // as wide as the cards under it.
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(16).cardBox()
            // “Let look-only commands run”: on unless turned off; for tasks that
            // ask every time.
            Toggle(isOn: Binding(get: { a.readOnly }, set: { store.act(["type": "autoReadOnly", "enabled": $0]) })) {
                VStack(alignment: .leading, spacing: 3) {
                    Text(L("auto.readOnly")).font(.system(size: 15, weight: .bold))
                        .fixedSize(horizontal: false, vertical: true)
                    Text(L("auto.readOnlySmall")).font(.system(size: 12)).foregroundStyle(Color.csSecondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            .toggleStyle(.switch).tint(Color.csGreen)
            .accessibilityLabel(L("auto.readOnly"))
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(16).cardBox()
            VStack(spacing: 0) {
                    row(title: L("auto.records"), sub: L("auto.recordsSmall"), on: view == "records") { choose("records") }
                    if view == "records" { pane(a).openedInPlace() }
            }
            .cardBox().clipShape(RoundedRectangle(cornerRadius: 20, style: .continuous))
            ListHead(title: L("auto.rules"))
            VStack(spacing: 0) {
                ForEach(a.projects, id: \.id) { p in
                    let n = a.rules(for: p.id).count
                    row(title: Fmt.project(p.name), sub: n > 0 ? L("auto.yourN %lld", n) : L("auto.onlyBase"), on: view == p.id) { choose(p.id) }
                    if view == p.id { pane(a).openedInPlace() }
                    if p.id != a.projects.last?.id { Rectangle().fill(Color.csLine).frame(height: 1).padding(.leading, 16) }
                }
            }
            .cardBox().clipShape(RoundedRectangle(cornerRadius: 20, style: .continuous))
            if a.projects.isEmpty { Text(L("auto.noProjects")).font(.system(size: 12)).foregroundStyle(Color.csSecondary).padding(.horizontal, 6) }
        }
    }

    private func row(title: String, sub: String, on: Bool, _ action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack(spacing: 12) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(title).font(.system(size: 14, weight: .semibold))
                    Text(sub).font(.system(size: 12)).foregroundStyle(Color.csSecondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
                Spacer(minLength: 4)
                RowChevron(open: on)
            }
            .padding(.horizontal, 16).padding(.vertical, 10).frame(minHeight: 52)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }

    // ------------------------------------------------------------------ records

    /// One line of the records: the newest of the same kind that day, with how many there were.
    private struct RecordGroup: Identifiable {
        let items: [AutoItem]
        var id: String { items[0].id }
        var first: AutoItem { items[0] }
    }

    /// By day, newest first; within a day the same verdict by the same rule in the same task is one
    /// line, “6 of this kind” (“11 allowed today” with 2 lines read as missing ones).
    private func days(_ items: [AutoItem]) -> [(String, [RecordGroup])] {
        var out: [(String, [RecordGroup])] = []
        for i in items {
            let d = i.at.map(Fmt.day) ?? "—"
            if out.last?.0 != d { out.append((d, [])) }
            var groups = out[out.count - 1].1
            if let k = groups.firstIndex(where: { same($0.first, i) }) {
                groups[k] = RecordGroup(items: groups[k].items + [i])
            } else {
                groups.append(RecordGroup(items: [i]))
            }
            out[out.count - 1].1 = groups
        }
        return out
    }

    private func same(_ a: AutoItem, _ b: AutoItem) -> Bool {
        a.verdict == b.verdict && a.ruleId == b.ruleId && a.project == b.project && a.taskName == b.taskName && !a.ruleId.isEmpty
    }

    @ViewBuilder private func records(_ a: AutoData) -> some View {
        PaneScroll {
            VStack(alignment: .leading, spacing: 10) {
                if let m = message { note(m) }
                if a.items.isEmpty {
                    Text(L("auto.noRecords")).font(.system(size: 14)).foregroundStyle(Color.csSecondary).padding(.top, 20)
                }
                ForEach(days(a.items), id: \.0) { day, groups in
                    Text(day).font(.system(size: 13, weight: .semibold)).foregroundStyle(Color.csSecondary).padding(.top, 6)
                    ForEach(groups) { g in record(g, a) }
                }
            }
        }
    }

    private func record(_ g: RecordGroup, _ a: AutoData) -> some View {
        let i = g.first
        let allow = i.verdict == "allow"
        return VStack(alignment: .leading, spacing: 8) {
            ItemHead(project: i.project, title: i.taskName, titleSize: 14) {
                HStack(spacing: 8) {
                    Text(allow ? L("auto.allowed") : L("auto.denied")).font(.system(size: 12, weight: .bold))
                        .padding(.horizontal, 7).padding(.vertical, 2)
                        .background(Capsule().fill(allow ? Color.csOkBg : Color.csDangerBg))
                        .foregroundStyle(allow ? Color.csOkFg : Color.csDangerText)
                    Text(i.at.map(TimeText.column) ?? "").font(.system(size: 12)).foregroundStyle(Color.csSecondary)
                        .lineLimit(1).fixedSize()
                }
            }
            // plain words first, the raw command grey under them; only the raw text when unread.
            PlainCommand(command: i.command, explain: i.explain)
            Text(L("auto.rule %@", ruleText(i))).font(.system(size: 12)).foregroundStyle(Color.csSecondary)
                .fixedSize(horizontal: false, vertical: true)
            if g.items.count > 1 {
                Text(L("auto.sameKind %lld", g.items.count)).font(.system(size: 12)).foregroundStyle(Color.csSecondary)
            }
            if i.ruleId.hasPrefix("r_") {
                // what undoing does, beside the button.
                HStack(spacing: 10) {
                    Button(L("auto.undoRule")) { undo = i }.buttonStyle(PillStyle(kind: .white, height: 30, font: 13)).fixedSize()
                    Text(L("auto.undoRuleSmall")).font(.system(size: 12)).foregroundStyle(Color.csSecondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
        }
        .padding(14).frame(maxWidth: .infinity, alignment: .leading)
        .background(RoundedRectangle(cornerRadius: 16).fill(Color.csInset))
    }

    /// “Reason: your rule npm test”“Reason: a routine kind: read version log” (one colon each). A built-in
    /// refusal is from a version before 2026-12-03 (records stay 30 days): CouchShip refuses nothing by
    /// itself any more.
    private func ruleText(_ i: AutoItem) -> String {
        guard i.ruleId.hasPrefix("base.") else { return L("auto.yourRule %@", i.ruleLabel) }
        let label = L("auto.base." + String(i.ruleId.dropFirst(5)))
        return i.verdict == "allow" ? L("auto.baseAllow %@", label) : L("auto.baseDeny %@", label)
    }

    /// decisions B-30:“Revoke this rule?”“Undo”“Keep it”; removing a rule asks the same way. Both say
    /// what happens either way.
    private func confirm(rule: String, explain: CmdExplain?, id: String, removing: Bool) -> some View {
        ZStack {
            Color.black.opacity(0.2).ignoresSafeArea().onTapGesture { undo = nil; removingRule = nil }
            VStack(alignment: .leading, spacing: 12) {
                Text(removing ? L("auto.removeQ") : L("auto.undoQ")).font(.system(size: 16, weight: .bold))
                PlainCommand(command: rule, explain: explain)
                Text(removing ? L("auto.removeBody") : L("auto.undoBody")).font(.system(size: 13)).foregroundStyle(Color.csSecondary).fixedSize(horizontal: false, vertical: true)
                Button(removing ? L("auto.remove") : L("auto.undoDo")) { remove(id); undo = nil; removingRule = nil }
                    .buttonStyle(PillStyle(kind: .danger, height: 40, font: 14))
                Button(removing ? L("auto.keepRemove") : L("auto.keep")) { undo = nil; removingRule = nil }
                    .buttonStyle(PillStyle(kind: .gray, height: 40, font: 14))
            }
            .padding(24).frame(width: 400)
            .background(RoundedRectangle(cornerRadius: 22).fill(Color.csCard).shadow(color: .black.opacity(0.2), radius: 24, y: 8))
        }
    }

    // ------------------------------------------------------------------ a project's rules

    /// The wider of “Allow” and “Deny” with its pill: the commands beside them start in one line.
    private var tagWidth: CGFloat {
        [L("auto.allowTag"), L("auto.denyTag")].map {
            ($0 as NSString).size(withAttributes: [.font: NSFont.systemFont(ofSize: 12, weight: .bold)]).width + 14
        }.max() ?? 0
    }

    @ViewBuilder private func rules(_ a: AutoData, _ project: String) -> some View {
        let name = a.projects.first { $0.id == project }?.name ?? ""
        PaneScroll {
            VStack(alignment: .leading, spacing: 12) {
                Text(L("auto.rulesSub")).font(.system(size: 12)).foregroundStyle(Color.csSecondary)
                if let m = message { note(m) }
                HStack {
                    Text(L("auto.yourRules")).font(.system(size: 15, weight: .bold))
                    Spacer()
                    Button(L("auto.addOne")) { withAnimation(Motion.move) { adding.toggle() }; message = nil }
                        .buttonStyle(PillStyle(kind: .soft, height: 30, font: 13)).fixedSize()
                }
                // “Add one” opens in place under its button (a popover is a window of its own
                // and never reached the screenshots, so that layer was never looked at).
                if adding {
                    addList(a, project).transition(Motion.appear)
                }
                VStack(spacing: 0) {
                    if a.rules(for: project).isEmpty { Text(L("auto.noRules")).font(.system(size: 13)).foregroundStyle(Color.csSecondary).padding(14) }
                    ForEach(a.rules(for: project)) { r in
                        HStack(alignment: .top, spacing: 10) {
                            Text(r.kind == "allow" ? L("auto.allowTag") : L("auto.denyTag")).font(.system(size: 12, weight: .bold))
                                .padding(.horizontal, 7).padding(.vertical, 2)
                                .background(Capsule().fill(r.kind == "allow" ? Color.csOkBg : Color.csDangerBg))
                                .foregroundStyle(r.kind == "allow" ? Color.csOkFg : Color.csDangerText)
                                // As wide as the longer of the two: what follows starts in one line.
                                .frame(minWidth: tagWidth, alignment: .leading)
                            PlainCommand(command: r.pattern, explain: r.explain)
                                .frame(maxWidth: .infinity, alignment: .leading)
                            Button(L("auto.remove")) { removingRule = r }.buttonStyle(PillStyle(kind: .white, height: 28, font: 12)).fixedSize()
                        }
                        .padding(.horizontal, 14).padding(.vertical, 9)
                    }
                }
                .background(RoundedRectangle(cornerRadius: 16).fill(Color.csInset))
                VStack(alignment: .leading, spacing: 2) {
                    Text(L("auto.baseline")).font(.system(size: 15, weight: .bold))
                    Text(L("auto.baselineSmall")).font(.system(size: 12)).foregroundStyle(Color.csSecondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
                .padding(.top, 4)
                alwaysAsks(a.alwaysAsk)
            }
        }
    }

    /// What always comes to the person: each in plain words, the command in brackets after it where
    /// there is one (`auto.base.*`).
    private func alwaysAsks(_ list: [BaseRule]) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            ForEach(list) { b in
                Text(L("auto.base." + String(b.id.dropFirst(5)))).font(.system(size: 13)).fixedSize(horizontal: false, vertical: true)
            }
        }
        .padding(14).frame(maxWidth: .infinity, alignment: .topLeading)
        .background(RoundedRectangle(cornerRadius: 16).fill(Color.csInset))
    }

    private func addList(_ a: AutoData, _ project: String) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack {
                Text(L("auto.addTitle")).font(.system(size: 14, weight: .bold))
                Spacer()
                Button(L("bar.cancel")) { withAnimation(Motion.move) { adding = false } }.buttonStyle(.plain).font(.system(size: 13, weight: .semibold)).foregroundStyle(Color.csSecondary)
            }
            Text(L("auto.addSmall")).font(.system(size: 12)).foregroundStyle(Color.csSecondary)
                .fixedSize(horizontal: false, vertical: true)
            if a.recent(for: project).isEmpty {
                Text(L("auto.noRecent")).font(.system(size: 12)).foregroundStyle(Color.csSecondary).padding(.vertical, 8)
            }
            ForEach(a.recent(for: project)) { c in
                HStack(alignment: .top, spacing: 8) {
                    VStack(alignment: .leading, spacing: 2) {
                        PlainCommand(command: c.pattern, explain: c.explain)
                        // The whole command, wrapped (commands show in full).
                        if c.command != c.pattern {
                            Text(verbatim: c.command).font(.system(size: 12, design: .monospaced)).foregroundStyle(Color.csSecondary)
                                .fixedSize(horizontal: false, vertical: true).textSelection(.enabled)
                        }
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    Button(L("auto.allowTag")) { add(project, "allow", c.pattern) }.buttonStyle(PillStyle(kind: .white, height: 28, font: 12)).fixedSize()
                    Button(L("auto.denyTag")) { add(project, "deny", c.pattern) }.buttonStyle(PillStyle(kind: .white, height: 28, font: 12)).fixedSize()
                }
                .padding(.vertical, 2)
            }
        }
        .padding(14).frame(maxWidth: .infinity, alignment: .leading)
        .background(RoundedRectangle(cornerRadius: 16, style: .continuous).fill(Color.csInset))
    }

    private func note(_ m: String) -> some View {
        Text(m).font(.system(size: 13, weight: .semibold)).foregroundStyle(Color.csDangerText)
            .padding(12).frame(maxWidth: .infinity, alignment: .leading)
            .background(RoundedRectangle(cornerRadius: 12).fill(Color.csDangerBg))
    }

    private func add(_ project: String, _ kind: String, _ pattern: String) {
        withAnimation(Motion.move) { adding = false }
        Task {
            let body = try? JSONSerialization.data(withJSONObject: ["type": "autoRuleAdd", "project_id": project, "kind": kind, "pattern": pattern])
            let r = try? await store.client.action(json: body ?? Data())
            switch r?["error"] as? String {
            case "hits_baseline":
                let rule = (r?["rule"] as? String).map { L("auto.base." + String($0.dropFirst(5))) } ?? ""
                message = L("auto.hitsBaseline %@", rule)
            case "too_broad": message = L("auto.tooBroad")
            case nil: message = nil
            default: message = L("auto.failed")
            }
        }
    }

    private func remove(_ id: String) {
        store.act(["type": "autoRuleRemove", "rule_id": id])
    }
}
