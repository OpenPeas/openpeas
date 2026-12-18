// Settings: one column, the sections in three groups (This Mac, Suggestions & history,
// Connection & About), each with a one-line summary and no icon, Uninstall apart in red at the
// bottom; a click opens one under its row, every one laid out the same way: one card per group, rows split by
// thin lines, the name with its control at the right, what it does under them.

import SwiftUI
import UniformTypeIdentifiers

@MainActor
@Observable
final class SettingsRoute {
    var section = Arg.value("-CouchShipSettings") ?? ""
}

/// What "Check now" calls; the app's updater (Sparkle) sets it.
@MainActor
enum Updater {
    static var check: () -> Void = {}
    static var lastResult: String?
}

struct SettingsPage: View {
    let store: StateStore
    let route: MainRoute
    let sel: SettingsRoute

    struct Section: Identifiable {
        let id: String
        let key: String
    }
    struct SectionGroup: Identifiable {
        let key: String
        let sections: [Section]
        var id: String { key }
    }
    /// "Computer" is now "Sleep", "Devices" is now "Phones & computers", "Work log" is now "Conversation history". The ids stay as they were (screenshots and the relaunch use them).
    static let groups: [SectionGroup] = [
        SectionGroup(key: "set.groupMac", sections: [
            Section(id: "general", key: "set.general"),
            Section(id: "notify", key: "set.notify"),
            Section(id: "computer", key: "set.computer"),
        ]),
        SectionGroup(key: "set.groupRecords", sections: [
            Section(id: "daily", key: "set.daily"),
            Section(id: "records", key: "set.records"),
            // Off the left column since Contacts came: its own page, unchanged.
            Section(id: "auto", key: "p.mac.autoRow"),
        ]),
        // "Phones & computers" is the rail's own "Phones" page since 2026-12-08: the group is "About".
        SectionGroup(key: "set.groupLink", sections: [
            Section(id: "about", key: "set.about"),
        ]),
    ]
    static var sections: [Section] { groups.flatMap(\.sections) }

    var body: some View {
        // While uninstalling and once it is done, the other groups no longer mean anything.
        let uninstalling = ["running", "done"].contains(Prefs(store.ui.settings).uninstall["state"].string ?? "")
        HStack(alignment: .top, spacing: 10) {
            ScrollView {
                VStack(alignment: .leading, spacing: 10) {
                    Text(L("rail.settings")).font(.system(size: 20, weight: .bold)).padding(.horizontal, 6).padding(.top, 8)
                    AccountCard(store: store).disabled(uninstalling).opacity(uninstalling ? 0.45 : 1)
                    PeopleAccountRows(store: store).disabled(uninstalling).opacity(uninstalling ? 0.45 : 1)
                    CloneSettingsRow(store: store, route: route)
                        .disabled(uninstalling).opacity(uninstalling ? 0.45 : 1)
                    ForEach(Self.groups) { g in
                        VStack(alignment: .leading, spacing: 6) {
                            Text(L(g.key)).font(.system(size: 12, weight: .semibold)).foregroundStyle(Color.csSecondary)
                                .padding(.leading, 8).padding(.top, 4)
                                .accessibilityAddTraits(.isHeader)
                            VStack(spacing: 0) {
                                ForEach(g.sections) { s in
                                    if s.id == "auto" {
                                        goRow(L(s.key)) { route.go("auto") }
                                    } else {
                                        row(s.id, L(s.key), summary(s.id), danger: false)
                                    }
                                    if sel.section == s.id { section(s.id).openedInPlace() }
                                    if s.id != g.sections.last?.id { Rectangle().fill(Color.csLine).frame(height: 1).padding(.leading, 16) }
                                }
                            }
                            .cardBox()
                            .clipShape(RoundedRectangle(cornerRadius: 20, style: .continuous))
                        }
                        .disabled(uninstalling)
                        .opacity(uninstalling ? 0.45 : 1)
                    }
                    VStack(spacing: 0) {
                        row("uninstall", L("set.uninstall"), L("set.uninstallSummary"), danger: true)
                        if sel.section == "uninstall" { section("uninstall").openedInPlace() }
                    }
                        .cardBox()
                        .clipShape(RoundedRectangle(cornerRadius: 20, style: .continuous))
                        .padding(.top, 6)
                }
                .padding(.bottom, 12)
            }
        }
    }

    /// A row that opens a page of its own.
    private func goRow(_ title: String, _ go: @escaping () -> Void) -> some View {
        Button(action: go) {
            HStack(spacing: 12) {
                Text(title).font(.system(size: 14, weight: .semibold))
                Spacer(minLength: 4)
                RowChevron()
            }
            .padding(.horizontal, 16).padding(.vertical, 10).frame(minHeight: 52)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }

    private func row(_ id: String, _ title: String, _ sub: String, danger: Bool) -> some View {
        Button { withAnimation(Motion.move) { sel.section = sel.section == id ? "" : id } } label: {
            HStack(spacing: 12) {
                VStack(alignment: .leading, spacing: 1) {
                    Text(title).font(.system(size: 14, weight: .semibold)).foregroundStyle(danger ? Color.csDangerText : Color.csText)
                    if !sub.isEmpty {
                        Text(sub).font(.system(size: 12)).foregroundStyle(subRed(id) ? Color.csRedText : Color.csSecondary)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }
                Spacer(minLength: 4)
                RowChevron(open: sel.section == id)
            }
            .padding(.horizontal, 16).padding(.vertical, 10).frame(minHeight: 52)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(sel.section == id ? .isSelected : [])
    }

    /// A summary that says something is wrong is red (the Mac won't stay awake, the account is off).
    private func subRed(_ id: String) -> Bool {
        let s = Prefs(store.ui.settings)
        switch id {
        case "computer": return s.keepAwake && s.keepAwakeRefused
        default: return false
        }
    }

    func summary(_ id: String) -> String {
        let p = PairingState(store.ui.setup)
        let s = Prefs(store.ui.settings)
        switch id {
        // the language and whether it opens at login, read from the system as the switch is.
        case "general":
            return AppLanguage.name(AppLanguage.next(AppLanguage.picked)) + "  " + (LoginItem.on ? L("set.loginOn") : L("set.loginOff"))
        case "notify": return s.notifications ? L("set.on") : L("set.off")
        case "computer":
            if s.keepAwake && s.keepAwakeRefused { return L("set.keepAwakeRefusedShort") }
            return s.keepAwake ? L("set.keepAwakeShort") : ""
        case "daily": return s.daily && s.retentionDays > 0 ? L("set.everyDay %@", Prefs.clock(s.dailyTime)) : L("set.off")
        case "records": return Prefs.recordsSummary(s.retentionDays)
        case "about":
            if case .available(let v) = UpdateState.shared.phase { return L("set.newer %@", v) }
            if let v = UpdateState.shared.newer { return L("set.newer %@", v) }
            return L("set.version %@", CoreClient.appVersion)
        default: return ""
        }
    }

    @ViewBuilder func section(_ id: String) -> some View {
        switch id {
        case "general": GeneralPane(store: store)
        case "notify": NotifyPane(store: store)
        case "computer": ComputerPane(store: store)
        case "daily": DailyPane(store: store, goRecords: { sel.section = "records" })
        case "records": RecordsPane(store: store)
        case "uninstall": UninstallPane(store: store, cancel: { sel.section = "general" })
        default: AboutPane(store: store)
        }
    }
}

// ------------------------------------------------------------------ shared bits

/// A settings pane: title, then its cards.
struct SettingsBox<Content: View>: View {
    let title: String
    @ViewBuilder let content: () -> Content
    @Environment(\.inPlace) private var inPlace
    var body: some View {
        PaneScroll {
            VStack(alignment: .leading, spacing: 14) {
                if !inPlace { Text(title).font(.system(size: 20, weight: .bold)).accessibilityAddTraits(.isHeader) }
                content()
            }
        }
    }
}

/// One card: the rows of one group, split by thin lines.
struct SettingsGroup<Content: View>: View {
    @ViewBuilder let content: () -> Content
    var body: some View {
        VStack(alignment: .leading, spacing: 0) { content() }
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(RoundedRectangle(cornerRadius: 16, style: .continuous).fill(Color.csInset))
    }
}

/// The one row layout of the settings (in place of the earlier two
/// columns): the name with its control at the right, and under them what it does, over the whole row;
/// `below` puts the control on its own line, only for many choices or a long explanation.
struct SetRow<Control: View>: View {
    let title: String
    var note: String? = nil
    var noteRed = false
    var titleRed = false
    var below = false
    @ViewBuilder let control: () -> Control

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            SetRowLayout {
                Text(title).font(.system(size: 14, weight: .semibold)).foregroundStyle(titleRed ? Color.csDangerText : Color.csText).fixedSize(horizontal: false, vertical: true)
                if !below { HStack(spacing: 10) { control() } }
            }
            if let note, !note.isEmpty {
                Text(note).font(.system(size: 13, weight: noteRed ? .semibold : .regular)).lineSpacing(1)
                    .foregroundStyle(noteRed ? Color.csRedText : Color.csBody)
                    .fixedSize(horizontal: false, vertical: true).frame(maxWidth: .infinity, alignment: .leading)
            }
            if below { control().padding(.top, 4) }
        }
        .padding(.horizontal, 16).padding(.vertical, 12)
    }
}

/// The name on the left, the control at the right end of the same line; where both do not fit, the
/// control goes under the name.
struct SetRowLayout: Layout {
    var gap: CGFloat = 12

    private func plan(_ width: CGFloat?, _ s: Subviews) -> (under: Bool, words: CGSize, control: CGSize, width: CGFloat) {
        let control = s.count > 1 ? s[1].sizeThatFits(.unspecified) : .zero
        let lead = control.width > 0 ? control.width + gap : 0
        let whole = s[0].sizeThatFits(.unspecified)
        let w = width.map { $0.isFinite ? $0 : 600 } ?? whole.width + lead
        if whole.width + lead <= w { return (false, whole, control, w) }
        // A switch is small: its name keeps most of the line anyway.
        if control.width <= 120 { return (false, s[0].sizeThatFits(ProposedViewSize(width: max(0, w - lead), height: nil)), control, w) }
        return (true, s[0].sizeThatFits(ProposedViewSize(width: w, height: nil)), control, w)
    }

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        guard !subviews.isEmpty else { return .zero }
        let p = plan(proposal.width, subviews)
        return CGSize(width: p.width, height: p.under ? p.words.height + 8 + p.control.height : max(p.words.height, p.control.height))
    }

    func placeSubviews(in b: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        guard !subviews.isEmpty else { return }
        let p = plan(b.width, subviews)
        let control = ProposedViewSize(p.control), words = ProposedViewSize(p.words)
        if p.under {
            subviews[0].place(at: b.origin, proposal: words)
            subviews[1].place(at: CGPoint(x: b.minX, y: b.minY + p.words.height + 8), proposal: control)
        } else {
            subviews[0].place(at: CGPoint(x: b.minX, y: b.midY - p.words.height / 2), proposal: words)
            if subviews.count > 1 {
                subviews[1].place(at: CGPoint(x: b.maxX - p.control.width, y: b.midY - p.control.height / 2), proposal: control)
            }
        }
    }
}

/// A choice in settings: the white button of "Record" with what is picked and 「⌄」;
/// the system's own menu with a tick.
struct SetMenu<Items: View>: View {
    let title: String
    let picked: String
    /// On a white card it is grey.
    var fill: Color = .csCard
    @ViewBuilder let items: () -> Items
    @State private var hover = false
    var body: some View {
        let shape = RoundedRectangle(cornerRadius: Corner.button, style: .continuous)
        Menu { items() } label: {
            (Text(verbatim: picked).font(.system(size: 13, weight: .semibold)).foregroundColor(Color.csText)
                + Text(verbatim: "  ") + Text(Image(systemName: "chevron.down")).font(.system(size: 10, weight: .bold)).foregroundColor(Color.csSecondary))
                .lineLimit(1).fixedSize()
        }
        .menuStyle(.borderlessButton).menuIndicator(.hidden).fixedSize()
        .padding(.horizontal, 12).frame(height: 32)
        .background(shape.fill(fill)).overlay(shape.fill(Color.black.opacity(hover ? 0.04 : 0)).allowsHitTesting(false))
        .onHover { hover = $0 }
        .animation(Motion.hover, value: hover)
        .accessibilityLabel(title).accessibilityValue(picked)
    }
}

extension SetRow where Control == EmptyView {
    init(title: String, note: String? = nil, noteRed: Bool = false) {
        self.init(title: title, note: note, noteRed: noteRed, below: false) { EmptyView() }
    }
}

/// A switch row (the same layout as every row).
struct SwitchRow: View {
    let title: String
    let note: String?
    let on: Bool
    let set: (Bool) -> Void
    var body: some View {
        SetRow(title: title, note: note) {
            Toggle(title, isOn: Binding(get: { on }, set: set)).labelsHidden()
                .toggleStyle(.switch).tint(Color.csGreen)
        }
    }
}

private struct Line: View {
    var body: some View { Rectangle().fill(Color.csLine).frame(height: 1).padding(.leading, 16) }
}

extension Prefs {
    /// "07:30" as the system writes times (12 / 24 hour).
    static func clock(_ hhmm: String) -> String {
        let p = hhmm.split(separator: ":").compactMap { Int($0) }
        guard p.count == 2, let d = Calendar.current.date(bySettingHour: p[0], minute: p[1], second: 0, of: Date()) else { return hhmm }
        return Fmt.time.string(from: d)
    }
}

// ------------------------------------------------------------------ General

struct GeneralPane: View {
    let store: StateStore
    @State private var loginError: String?
    @State private var recording = false
    @State private var taken = false
    @State private var monitor: Any?
    @State private var loginOn = LoginItem.on

    var body: some View {
        let s = Prefs(store.ui.settings)
        SettingsBox(title: L("set.general")) {
            SettingsGroup {
                LanguageRow()
                Line()
                LookRow()
                Line()
                if HandOver.hasClaudeApp {
                    PlaceRow(store: store)
                    Line()
                }
                SetRow(title: L("set.login"), note: loginError ?? L("set.loginNote"), noteRed: loginError != nil) {
                    Toggle(L("set.login"), isOn: Binding(get: { loginOn }, set: { on in
                        LoginItem.chosen()
                        loginError = LoginItem.set(on)
                        loginOn = LoginItem.on
                        store.act(["type": "setLaunchAtLogin", "on": loginOn])
                    }))
                    .labelsHidden().toggleStyle(.switch).tint(Color.csGreen)
                }
                Line()
                SetRow(title: L("set.hotkey"), note: taken ? L("set.hotkeyTaken") : L("set.hotkeyNote"), noteRed: taken) {
                    HStack(spacing: 8) {
                        if recording {
                            Text(L("set.hotkeyPress")).font(.system(size: 13, weight: .semibold))
                                .padding(.horizontal, 10).frame(height: 28)
                                .background(RoundedRectangle(cornerRadius: 8).fill(Color.csSelected))
                        } else if let k = s.hotkey.flatMap(Hotkey.init(text:)) {
                            Text(verbatim: k.display).font(.system(size: 13, weight: .semibold, design: .rounded))
                                .lineLimit(1).fixedSize()
                                .padding(.horizontal, 10).frame(height: 28)
                                .background(RoundedRectangle(cornerRadius: 8).fill(Color.csCard))
                        } else {
                            // not set is plain grey words, not something that looks like a button.
                            Text(L("set.hotkeyNone")).font(.system(size: 13)).foregroundStyle(Color.csSecondary)
                        }
                        if s.hotkey != nil && !recording {
                            Button(L("set.hotkeyClear")) { store.act(["type": "setHotkey"]); HotkeyCenter.shared.set(nil) }
                                .buttonStyle(PillStyle(kind: .white, height: 32, font: 13)).fixedSize()
                        }
                        Button(recording ? L("bar.cancel") : L("set.hotkeyRecord")) { recording ? stop() : record() }
                            .buttonStyle(PillStyle(kind: .white, height: 32, font: 13)).fixedSize()
                    }
                }
                if taken {
                    Text(L("set.hotkeyTakenSmall")).font(.system(size: 12)).foregroundStyle(Color.csSecondary)
                        .fixedSize(horizontal: false, vertical: true)
                        .padding(.horizontal, 16).padding(.bottom, 12).padding(.top, -6)
                }
            }
        }
        .onAppear { loginOn = LoginItem.on }
        .onDisappear { stop() }
    }

    private func record() {
        taken = false
        recording = true
        monitor = NSEvent.addLocalMonitorForEvents(matching: .keyDown) { e in
            if e.keyCode == 53 && e.modifierFlags.intersection([.command, .shift, .option, .control]).isEmpty { stop(); return nil }
            guard let k = Hotkey(event: e) else { return nil }
            if k.systemTaken { taken = true; return nil }
            store.act(["type": "setHotkey", "key": k.text])
            HotkeyCenter.shared.set(k)
            stop()
            return nil
        }
    }

    private func stop() {
        recording = false
        if let m = monitor { NSEvent.removeMonitor(m) }
        monitor = nil
    }
}

/// "Language" (General): a menu with "Follow this Mac (…)" and the six;
/// it takes effect on the next launch, so once the pick changes what that would show, a line and
/// "Reopen now" appear.
struct LanguageRow: View {
    @State private var picked = AppLanguage.picked

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            SetRow(title: L("set.language"), note: L("set.languageNote")) {
                let follow = L("set.languageFollow %@", AppLanguage.name(AppLanguage.system))
                SetMenu(title: L("set.language"), picked: picked.map(AppLanguage.name) ?? follow) {
                    Picker(L("set.language"), selection: Binding(get: { picked ?? "" }, set: { v in
                        picked = v.isEmpty ? nil : v
                        AppLanguage.pick(picked)
                    })) {
                        Text(follow).tag("")
                        Divider()
                        ForEach(AppLanguage.all, id: \.code) { l in Text(verbatim: l.name).tag(l.code) }
                    }
                    .pickerStyle(.inline).labelsHidden()
                }
                .accessibilityIdentifier("language")
            }
            if AppLanguage.next(picked) != AppLanguage.atLaunch {
                HStack(spacing: 12) {
                    Text(L("set.languageRelaunchNote")).font(.system(size: 12, weight: .semibold))
                        .fixedSize(horizontal: false, vertical: true)
                    Spacer(minLength: 8)
                    Button(L("set.languageRelaunch")) { AppLanguage.relaunch() }
                        .buttonStyle(PillStyle(kind: .primary, height: 30, font: 12)).fixedSize()
                        .accessibilityIdentifier("relaunch")
                }
                .padding(.horizontal, 16).padding(.bottom, 12)
            }
        }
    }
}

/// Appearance: System / Light / Dark, as on the phone. Takes effect at once, every window of ours.
struct LookRow: View {
    @State private var picked = AppLook.picked

    var body: some View {
        SetRow(title: L("set.look"), note: L("set.lookNote")) {
            SetMenu(title: L("set.look"), picked: picked.name) {
                Picker(L("set.look"), selection: Binding(get: { picked }, set: { v in
                    picked = v
                    AppLook.pick(v)
                })) {
                    Text(AppLook.system.name).tag(AppLook.system)
                    Divider()
                    Text(AppLook.light.name).tag(AppLook.light)
                    Text(AppLook.dark.name).tag(AppLook.dark)
                }
                .pickerStyle(.inline).labelsHidden()
            }
            .accessibilityIdentifier("look")
        }
    }
}

// ------------------------------------------------------------------ Notifications, Sleep

struct NotifyPane: View {
    let store: StateStore
    var body: some View {
        let s = Prefs(store.ui.settings)
        SettingsBox(title: L("set.notify")) {
            SettingsGroup {
                SwitchRow(title: L("set.notifications"), note: L("p.mac.notifyNote"), on: s.notifications) { store.act(["type": "setNotifications", "on": $0]) }
                Line()
                SwitchRow(title: L("set.presenceQuiet"), note: L("set.presenceQuietNote"), on: s.presenceQuiet) { store.act(["type": "setPresenceQuiet", "on": $0]) }
            }
        }
    }
}

struct ComputerPane: View {
    let store: StateStore
    var body: some View {
        let s = Prefs(store.ui.settings)
        SettingsBox(title: L("set.computer")) {
            SettingsGroup {
                // when the system said no the line under the name says so in red,
                // and the settings list says so too, so the switch and the list don't disagree.
                if s.keepAwake && s.keepAwakeRefused {
                    SwitchRow(title: L("set.keepAwake"), note: nil, on: s.keepAwake) { store.act(["type": "setKeepAwake", "on": $0]) }
                    Text(L("set.keepAwakeRefused")).font(.system(size: 12, weight: .semibold)).foregroundStyle(Color.csRedText)
                        .fixedSize(horizontal: false, vertical: true)
                        .padding(.horizontal, 16).padding(.top, -6).frame(maxWidth: .infinity, alignment: .leading)
                    Text(L("set.keepAwakeNote")).font(.system(size: 12)).foregroundStyle(Color.csSecondary)
                        .fixedSize(horizontal: false, vertical: true)
                        .padding(.horizontal, 16).padding(.top, 4).padding(.bottom, 12).frame(maxWidth: .infinity, alignment: .leading)
                } else {
                    SwitchRow(title: L("set.keepAwake"), note: L("set.keepAwakeNote"), on: s.keepAwake) { store.act(["type": "setKeepAwake", "on": $0]) }
                }
            }
        }
    }
}

// ------------------------------------------------------------------ Daily suggestions

struct DailyPane: View {
    let store: StateStore
    var goRecords: () -> Void = {}
    @State private var editing = false
    @State private var time = Date()

    var body: some View {
        let s = Prefs(store.ui.settings)
        SettingsBox(title: L("set.daily")) {
            SettingsGroup {
                if s.retentionDays == 0 {
                    // "Off" leaves nothing to suggest from (website 2.3; the core refuses
                    // `records_off`): why it's off, first, with the way there.
                    SetRow(title: L("set.dailyNeedsRecords"), note: nil) {
                        Button(L("set.goRecords"), action: goRecords)
                            .buttonStyle(PillStyle(kind: .white, height: 30, font: 13)).fixedSize()
                    }
                    Line()
                }
                // three short lines, no model name.
                SwitchRow(title: L("set.daily"), note: [L("set.daily1"), L("set.daily2 %@", Prefs.clock(s.dailyTime))].joined(separator: "\n"),
                          on: s.daily && s.retentionDays > 0) {
                    store.act(["type": "setDaily", "on": $0])
                }
                .disabled(s.retentionDays == 0)
                .opacity(s.retentionDays == 0 ? 0.5 : 1)
                if s.daily && s.retentionDays > 0 {
                    Line()
                    SetRow(title: L("set.dailyTime"), note: editing ? nil : L("set.everyDay %@", Prefs.clock(s.dailyTime))) {
                        HStack(spacing: 8) {
                            if editing {
                                DatePicker("", selection: $time, displayedComponents: .hourAndMinute).labelsHidden().fixedSize()
                                Button(L("apd3.save")) {
                                    let c = Calendar.current.dateComponents([.hour, .minute], from: time)
                                    store.act(["type": "setDaily", "on": true, "time": String(format: "%02d:%02d", c.hour ?? 11, c.minute ?? 30)])
                                    editing = false
                                }
                                .buttonStyle(PillStyle(kind: .primary, height: 32, font: 13)).fixedSize()
                            } else {
                                Button(L("set.changeTime")) {
                                    let p = s.dailyTime.split(separator: ":").compactMap { Int($0) }
                                    time = Calendar.current.date(bySettingHour: p.first ?? 11, minute: p.last ?? 30, second: 0, of: Date()) ?? Date()
                                    editing = true
                                }
                                .buttonStyle(PillStyle(kind: .white, height: 32, font: 13)).fixedSize()
                            }
                        }
                    }
                }
            }
            // "Your habits": what Claude learned from how you handle
            // suggestions; each can be deleted and is never written back.
            let habits = store.ui.settings["habits"].array
            Text(L("set.habits")).font(.system(size: 16, weight: .bold)).padding(.top, 6)
            Text(L("set.habitsSmall")).font(.system(size: 12)).foregroundStyle(Color.csSecondary)
                .fixedSize(horizontal: false, vertical: true)
            SettingsGroup {
                if habits.isEmpty {
                    Text(L("set.habitsEmpty")).font(.system(size: 13)).foregroundStyle(Color.csSecondary)
                        .fixedSize(horizontal: false, vertical: true)
                        .padding(.horizontal, 16).padding(.vertical, 12)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
                ForEach(Array(habits.enumerated()), id: \.offset) { i, h in
                    if i > 0 { Line() }
                    HStack(alignment: .top, spacing: 10) {
                        Text(h["text"].string ?? "").font(.system(size: 13)).fixedSize(horizontal: false, vertical: true)
                            .frame(maxWidth: .infinity, alignment: .leading)
                        Button(L("set.habitRemove")) { store.act(["type": "habitRemove", "habit_id": h["id"].string ?? ""]) }
                            .buttonStyle(PillStyle(kind: .white, height: 28, font: 12)).fixedSize()
                    }
                    .padding(.horizontal, 16).padding(.vertical, 10)
                }
            }
        }
    }
}

// ------------------------------------------------------------------ Conversation history

struct RecordsPane: View {
    let store: StateStore
    @State private var confirm = false
    var body: some View {
        let s = Prefs(store.ui.settings)
        SettingsBox(title: L("set.records")) {
            SettingsGroup {
                SetRow(title: L("set.keepHowLong"), note: L("set.recordsNote"), below: true) {
                    VStack(alignment: .leading, spacing: 8) {
                        HStack(spacing: 8) {
                            ForEach(Prefs.retentionChoices, id: \.self) { d in
                                Button(d == 0 ? L("set.noRecords") : L("set.days %lld", d)) { store.act(["type": "setRetentionDays", "days": d]) }
                                    .buttonStyle(PillStyle(kind: s.retentionDays == d ? .primary : .white, height: 32, font: 13))
                                    .accessibilityAddTraits(s.retentionDays == d ? .isSelected : [])
                            }
                        }
                        if s.retentionDays == 0 {
                            // website 2.3: nothing kept, and no daily suggestions.
                            Text(L("set.noRecordsNote")).font(.system(size: 12)).foregroundStyle(Color.csSecondary).fixedSize(horizontal: false, vertical: true)
                        }
                    }
                }
                // with nothing kept there is nothing to clear.
                if s.retentionDays > 0 {
                    Line()
                    SetRow(title: L("set.clearAll"), note: L("set.clearAllNote")) {
                        Button(L("set.clear")) { confirm = true }.buttonStyle(PillStyle(kind: .danger, height: 30, font: 13)).fixedSize()
                    }
                }
            }
        }
        .overlay {
            if confirm {
                // says what goes with it (the core's clear_records: the operation log too) and
                // what stays (the auto-allow record, cards, tasks, usage).
                ConfirmCard(title: L("set.clearQ"), message: L("set.clearBody"), doIt: L("set.clearDo"), keep: L("set.clearKeep"),
                            yes: { store.act(["type": "clearWorkRecords"]); confirm = false }, no: { confirm = false })
            }
        }
    }
}

/// The confirm card (light red does it, grey doesn't).
struct ConfirmCard: View {
    let title: String
    let message: String
    let doIt: String
    let keep: String
    let yes: () -> Void
    let no: () -> Void
    var body: some View {
        ZStack {
            Color.black.opacity(0.35).ignoresSafeArea().onTapGesture(perform: no)
            VStack(alignment: .leading, spacing: 12) {
                Text(title).font(.system(size: 16, weight: .bold))
                Text(message).font(.system(size: 13)).foregroundStyle(Color.csSecondary).fixedSize(horizontal: false, vertical: true)
                Button(doIt, action: yes).buttonStyle(PillStyle(kind: .danger, height: 40, font: 14))
                Button(keep, action: no).buttonStyle(PillStyle(kind: .gray, height: 40, font: 14))
            }
            .padding(24).frame(width: 400)
            .background(RoundedRectangle(cornerRadius: 22, style: .continuous).fill(Color.csCard).shadow(color: .black.opacity(0.2), radius: 24, y: 8))
        }
    }
}

// ------------------------------------------------------------------ About

struct AboutPane: View {
    let store: StateStore
    @State private var exported: String?
    @State private var licenses = false

    static let site = "https://openpeas.com"
    /// The two legal pages are on the website in all six languages, each under its own prefix
    /// (English at the root); a language without one opens the English page.
    static func legal(_ page: String, in lang: String = AppLanguage.match(Bundle.main.preferredLocalizations)) -> String {
        let at = ["zh-Hans": "/zh", "ja": "/ja", "ko": "/ko", "fr": "/fr", "es": "/es"]
        return (at[lang] ?? "") + "/legal/" + page
    }

    var body: some View {
        let s = Prefs(store.ui.settings)
        let u = UpdateState.shared
        SettingsBox(title: L("set.about")) {
            SettingsGroup {
                kv("OpenPeas", L("set.version %@", CoreClient.appVersion))
                Line()
                kv("Claude Code", s.claudeVersion.map { L("set.version %@", $0) } ?? L("set.notSeen"))
                Line()
                kv(L("set.plugin"), s.pluginState == .ok ? L("set.pluginOk") : s.pluginState == .old ? L("set.pluginOld") : L("set.notSeen"),
                   red: s.pluginState == .old)
            }
            SettingsGroup {
                // whether this is the newest, and when that was checked; the button checks now.
                SetRow(title: updateTitle(u), note: u.lastCheck.map { L("set.checkedAt %@", Fmt.dayTime($0)) }) {
                    Button(L("set.checkNow")) { Updater.check() }.buttonStyle(PillStyle(kind: .white, height: 30, font: 13)).fixedSize()
                }
                Line()
                // the same choice as "Update automatically from now on?".
                SwitchRow(title: L("set.autoUpdate"), note: L("set.autoUpdateNote"), on: u.auto) { on in
                    u.auto = on
                    u.onAuto(on)
                }
                Line()
                // what the report is for.
                SetRow(title: L("set.diag"), note: exported ?? L("set.diagNote")) {
                    Button(L("set.diagExport")) { export() }.buttonStyle(PillStyle(kind: .white, height: 30, font: 13)).fixedSize()
                }
            }
            SettingsGroup {
                link(L("set.help"), "/faq")
                Line()
                link(L("set.contact"), "/contact")
                Line()
                link(L("set.privacy"), Self.legal("privacy-policy"))
                Line()
                link(L("set.terms"), Self.legal("terms"))
                Line()
                Button { withAnimation(Motion.move) { licenses.toggle() } } label: {
                    HStack { Text(L("set.licenses")).font(.system(size: 14, weight: .semibold)); Spacer(); RowChevron(open: licenses) }
                        .padding(.horizontal, 16).padding(.vertical, 12).contentShape(Rectangle())
                }
                .buttonStyle(.plain)
            }
            if licenses {
                Text(Self.licenseText).font(.system(size: 12, design: .monospaced)).textSelection(.enabled)
                    .padding(14).frame(maxWidth: .infinity, alignment: .leading)
                    .background(RoundedRectangle(cornerRadius: 12).fill(Color.csInset))
            }
        }
    }

    private func updateTitle(_ u: UpdateState) -> String {
        if case .available(let v) = u.phase { return L("set.newer %@", v) }
        if let v = u.newer { return L("set.newer %@", v) }
        return u.lastCheck == nil ? L("set.notChecked") : L("set.upToDate")
    }

    static var licenseText: String {
        Bundle.main.url(forResource: "Licenses", withExtension: "txt").flatMap { try? String(contentsOf: $0, encoding: .utf8) } ?? ""
    }

    private func kv(_ k: String, _ v: String, red: Bool = false) -> some View {
        HStack(spacing: 14) {
            Text(k).font(.system(size: 14, weight: .semibold))
            Spacer(minLength: 8)
            Text(v).font(.system(size: 13)).foregroundStyle(red ? Color.csRedText : Color.csSecondary).multilineTextAlignment(.trailing)
        }
        .padding(.horizontal, 16).padding(.vertical, 12)
    }

    private func link(_ title: String, _ path: String) -> some View {
        Button { NSWorkspace.shared.open(URL(string: Self.site + path)!) } label: {
            HStack { Text(title).font(.system(size: 14, weight: .semibold)); Spacer(); Image(systemName: "arrow.up.right").font(.system(size: 11, weight: .semibold)).foregroundStyle(Color.csFaint) }
                .padding(.horizontal, 16).padding(.vertical, 12).contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }

    private func export() {
        let p = NSSavePanel()
        p.nameFieldStringValue = "OpenPeas-diagnostics.json"
        p.allowedContentTypes = [.json]
        guard p.runModal() == .OK, let url = p.url else { return }
        Task {
            let body = try? JSONSerialization.data(withJSONObject: ["type": "exportDiagnostics", "path": url.path])
            let r = try? await store.client.action(json: body ?? Data())
            exported = (r?["ok"] as? Bool) == true ? L("set.diagSaved %@", url.lastPathComponent) : L("set.diagFailed")
        }
    }
}

// ------------------------------------------------------------------ Uninstall

struct UninstallPane: View {
    let store: StateStore
    var cancel: () -> Void = {}
    @State private var started = false
    @State private var login: UninstallRow.State?

    var body: some View {
        let u = Prefs(store.ui.settings).uninstall
        // the three Claude Code steps are one line.
        let rows = UninstallRow.display(UninstallRow.rows(u, login: login))
        let state = u["state"].string
        SettingsBox(title: title(state)) {
            if !started && state == nil {
                Text(L("un.lead")).font(.system(size: 13)).foregroundStyle(Color.csSecondary).fixedSize(horizontal: false, vertical: true)
            }
            if state == "running" || (started && state == nil) {
                // how long, and not to close the window.
                Text(L("un.runningNote")).font(.system(size: 13, weight: .semibold)).fixedSize(horizontal: false, vertical: true)
            }
            if state == "stopped" {
                Text(L("un.stopped %@", rows.first { if case .failed = $0.state { true } else { false } }.map { L("un.step." + $0.id) } ?? ""))
                    .font(.system(size: 13)).fixedSize(horizontal: false, vertical: true)
            }
            SettingsGroup {
                ForEach(Array(rows.enumerated()), id: \.element.id) { i, r in
                    HStack(alignment: .top, spacing: 10) {
                        icon(r.state, number: i + 1, before: state == nil && !started).padding(.top, 1)
                        VStack(alignment: .leading, spacing: 2) {
                            Text(L("un.step." + r.id)).font(.system(size: 14, weight: .semibold)).fixedSize(horizontal: false, vertical: true)
                            if let sub = UninstallRow.sub(r.id) {
                                Text(sub).font(.system(size: 12)).foregroundStyle(Color.csSecondary).fixedSize(horizontal: false, vertical: true)
                            }
                        }
                        .frame(maxWidth: .infinity, alignment: .leading)
                        Text(label(r.state)).font(.system(size: 13)).foregroundStyle(isFailed(r.state) ? Color.csRedText : Color.csSecondary)
                            .multilineTextAlignment(.trailing)
                    }
                    .padding(.horizontal, 16).padding(.vertical, 11)
                    if r.id != rows.last?.id { Line() }
                }
            }
            Text(state == "done" ? L("un.doneNote") : state == "stopped" ? L("un.stoppedNote") : L("un.note"))
                .font(.system(size: 12)).foregroundStyle(Color.csSecondary).fixedSize(horizontal: false, vertical: true)
            // the buttons end where the card ends, in the same place in every state.
            HStack(spacing: 10) {
                Spacer()
                switch state {
                case nil:
                    Button(L("bar.cancel")) { cancel() }.buttonStyle(PillStyle(kind: .gray, height: 38, font: 14))
                        .frame(minWidth: 120).fixedSize(horizontal: true, vertical: false).disabled(started)
                    Button(L("un.go")) { start() }.buttonStyle(PillStyle(kind: started ? .disabled : .danger, height: 38, font: 14))
                        .frame(minWidth: 140).fixedSize(horizontal: true, vertical: false).disabled(started)
                case "stopped":
                    Button(L("un.quit")) { NSApp.terminate(nil) }.buttonStyle(PillStyle(kind: .gray, height: 38, font: 14))
                        .frame(minWidth: 120).fixedSize(horizontal: true, vertical: false)
                    // trying again is not dangerous: the main colour, not red.
                    Button(L("un.retry")) { start() }.buttonStyle(PillStyle(kind: .primary, height: 38, font: 14))
                        .frame(minWidth: 140).fixedSize(horizontal: true, vertical: false)
                case "done":
                    Button(L("apd4.done")) { finish() }.buttonStyle(PillStyle(kind: login == nil ? .disabled : .primary, height: 38, font: 14))
                        .frame(minWidth: 140).fixedSize(horizontal: true, vertical: false)
                        .disabled(login == nil)
                default:
                    // Running: the rows already turn; no second wheel here.
                    EmptyView()
                }
            }
        }
        .onChange(of: state) { _, s in if s == "done" && login == nil { removeLogin() } }
        .onAppear { if state == "done" && login == nil { removeLogin() } }
    }

    private func title(_ s: String?) -> String {
        switch s {
        case "running": L("un.running")
        case "done": L("un.done")
        case "stopped": L("un.stoppedTitle")
        default: started ? L("un.running") : L("un.title")
        }
    }

    private func isFailed(_ s: UninstallRow.State) -> Bool { if case .failed = s { true } else { false } }

    private func label(_ s: UninstallRow.State) -> String {
        switch s {
        case .waiting: ""
        case .running: L("un.doing")
        case .ok: L("un.ok")
        case .failed(let e): L("un.failed %@", e.isEmpty ? "—" : (e == "server" ? L("un.serverDown") : e))
        case .notDone: L("un.notDone")
        }
    }

    /// before starting, the order as numbers (an empty circle looked like a box to tick).
    @ViewBuilder private func icon(_ s: UninstallRow.State, number: Int, before: Bool) -> some View {
        if before {
            Text(verbatim: "\(number)").font(.system(size: 12, weight: .semibold)).foregroundStyle(Color.csSecondary)
                .frame(width: 18, height: 18).background(Circle().fill(Color.csCard))
        } else {
            switch s {
            case .ok: Image(systemName: "checkmark.circle.fill").foregroundStyle(Color.csGreen).frame(width: 18)
            case .failed: Image(systemName: "xmark.circle.fill").foregroundStyle(Color.csRed).frame(width: 18)
            case .running: ProgressView().controlSize(.mini).frame(width: 18)
            default: Image(systemName: "circle.dotted").foregroundStyle(Color.csFaint).frame(width: 18)
            }
        }
    }

    private func start() {
        started = true
        CoreLauncher.stopping()   // the core goes away with the uninstall: don't start it again
        store.act(["type": "uninstall"])
    }

    /// The app's own step: no longer opened at login.
    private func removeLogin() {
        if let e = LoginItem.set(false), LoginItem.on { login = .failed(e) } else { login = .ok }
    }

    /// "Done": the app goes to the Trash and quits (Uninstall3).
    private func finish() {
        let app = Bundle.main.bundleURL
        if app.path.hasPrefix("/Applications") || app.path.contains("/Applications/") {
            NSWorkspace.shared.recycle([app]) { _, _ in DispatchQueue.main.async { NSApp.terminate(nil) } }
        } else {
            NSApp.terminate(nil)
        }
    }
}
