// When something is wrong, and updates: each explain screen is a card laid over the
// window and closes back to where you were; the server wanting a newer app (`min_version`) is a
// whole-window page; the update cards follow `UpdateState` (Sparkle drives it).
// The banner says only what happened; the explain screen says what the
// banner doesn't — since when, what it affects, what to do, what happens if you don't — with a
// "Details" folded by default above the buttons (versions, paths, why it can't be answered here).

import AppKit
import SwiftUI

/// Where an update stands (set from Sparkle; the cards only draw it).
@MainActor
@Observable
final class UpdateState {
    static let shared = UpdateState()
    enum Phase: Equatable { case none, ask, available(String), updating, failed }
    var phase: Phase = .none
    var current: String = CoreClient.appVersion
    /// A newer version Sparkle found, kept after "Maybe later" (settings › about says it).
    var newer: String?
    /// When the last check ran (settings > about: "Checked today 09:12").
    var lastCheck: Date?
    /// Whether new versions download by themselves (settings › about "Update automatically").
    var auto = false
    /// How much of the new version is downloaded, 0…1, while updating; nil when unknown.
    var progress: Double?
    /// Set by the updater: what the buttons do.
    var onAuto: (Bool) -> Void = { _ in }
    var onInstall: () -> Void = {}
    var onLater: () -> Void = {}
    var onCheck: () -> Void = {}
    func dismiss() { phase = .none }
}

private struct OverlayCard<Content: View>: View {
    let close: () -> Void
    @ViewBuilder let content: () -> Content
    var body: some View {
        // The window darkens, the card grows into place from a little smaller;
        // dark enough that what's behind doesn't look clickable.
        ZStack {
            Color.black.opacity(0.35).ignoresSafeArea().onTapGesture(perform: close)
                .transition(.opacity)
            VStack(alignment: .leading, spacing: 14) { content() }
                .padding(26).frame(width: 460, alignment: .leading)
                .background(RoundedRectangle(cornerRadius: 24, style: .continuous).fill(Color.csCard)
                    .shadow(color: .black.opacity(0.25), radius: 30, y: 10))
                .onKeyPress(.escape) { close(); return .handled }
                .transition(Motion.overlay)
        }
    }
}

/// The note under a title, and the two buttons (the main one on the right).
private func note(_ t: String) -> some View {
    Text(t).font(.system(size: 13)).foregroundStyle(Color.csSecondary).fixedSize(horizontal: false, vertical: true)
}

private func small(_ t: String) -> some View {
    Text(t).font(.system(size: 12)).foregroundStyle(Color.csSecondary).fixedSize(horizontal: false, vertical: true)
}

/// Side by side when both titles fit on one line; else the main one above, each the full width
/// (2026-11-23: "Disconnect This Computer" was folded inside its pill at 1100×700).
private func twoButtons(_ left: String?, _ right: String, leftKind: PillKind = .gray, rightKind: PillKind = .primary,
                        leftAction: @escaping () -> Void = {}, rightAction: @escaping () -> Void) -> some View {
    ViewThatFits(in: .horizontal) {
        EqualRow(spacing: 10) {
            if let left { Button(left, action: leftAction).buttonStyle(PillStyle(kind: leftKind, height: 40, font: 14)) }
            Button(right, action: rightAction).buttonStyle(PillStyle(kind: rightKind, height: 40, font: 14))
        }
        VStack(spacing: 8) {
            Button(right, action: rightAction).buttonStyle(PillStyle(kind: rightKind, height: 40, font: 14))
            if let left { Button(left, action: leftAction).buttonStyle(PillStyle(kind: leftKind, height: 40, font: 14)) }
        }
    }
}

/// Buttons side by side, all as wide as the widest title needs; its ideal width is that, so a
/// ViewThatFits around it moves on when the titles don't fit (equal halves cut the longer one).
struct EqualRow: Layout {
    var spacing: CGFloat = 10
    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let ideal = subviews.map { $0.sizeThatFits(.unspecified) }
        let n = CGFloat(subviews.count)
        let need = (ideal.map(\.width).max() ?? 0) * n + spacing * max(0, n - 1)
        return CGSize(width: proposal.width ?? need, height: ideal.map(\.height).max() ?? 0)
    }
    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        let n = CGFloat(subviews.count)
        guard n > 0 else { return }
        let w = (bounds.width - spacing * (n - 1)) / n
        for (i, v) in subviews.enumerated() {
            v.place(at: CGPoint(x: bounds.minX + CGFloat(i) * (w + spacing), y: bounds.minY),
                    proposal: ProposedViewSize(width: w, height: bounds.height))
        }
    }
}

/// "Details", folded by default (the same as the cards' "Details"): version numbers, paths,
/// commands, why something can't be answered here. Also used by the first-run screens.
struct FoldDetails<Content: View>: View {
    @State private var open = false
    @ViewBuilder let content: () -> Content
    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Button { withAnimation(Motion.move) { open.toggle() } } label: {
                HStack(spacing: 4) {
                    Text(L("explain.details")).font(.system(size: 12, weight: .semibold))
                    Image(systemName: open ? "chevron.up" : "chevron.down").font(.system(size: 9, weight: .semibold)).accessibilityHidden(true)
                }
                .foregroundStyle(Color.csSecondary)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityAddTraits(open ? .isSelected : [])
            if open {
                VStack(alignment: .leading, spacing: 6) { content() }
                    .font(.system(size: 12)).foregroundStyle(Color.csSecondary)
                    .textSelection(.enabled)
                    .padding(12).frame(maxWidth: .infinity, alignment: .leading)
                    .background(RoundedRectangle(cornerRadius: 12, style: .continuous).fill(Color.csInset))
            }
        }
    }
}

/// One explain screen per banner kind (the banner's click opens it).
struct ExplainCard: View {
    let store: StateStore
    let kind: String
    let update: UpdateState
    let close: () -> Void

    var body: some View {
        OverlayCard(close: close) { ExplainContent(store: store, kind: kind, update: update, close: close) }
    }
}

/// What an explain screen says and its buttons: laid over the main window (ExplainCard), or as the
/// mini window's own page.
struct ExplainContent: View {
    let store: StateStore
    let kind: String
    let update: UpdateState
    let close: () -> Void

    /// The kinds that have one (the others, e.g. `min_version`, are a whole page of the main window).
    static let kinds: Set<String> = ["core_down", "account_disabled", "relay_down", "plugin_broken", "no_claude", "reopen"]

    var body: some View {
        let p = PairingState(store.ui.setup)
        Group {
            switch kind {
            case "core_down":
                head(L("explain.coreTitle"))
                facts(since: L("explain.coreSince"), impact: L("explain.coreImpact"), todo: L("explain.coreDo"), skip: L("explain.coreSkip"))
                FoldDetails {
                    Text(L("explain.coreWhy"))
                    Text(L("explain.appVersion %@", CoreClient.appVersion))
                    Text(L("explain.socket %@", store.client.socketPath)).font(.system(size: 12, design: .monospaced))
                }
                twoButtons(L("explain.export"), L("explain.retry"), leftAction: { Diagnostics.export(store) }) {
                    Task { await CoreKeeper.ensure(store.client) }
                    close()
                }
            case "account_disabled":
                head(L("banner.disabled"))
                facts(since: L("explain.disabledSince"), impact: L("explain.disabledImpact"), todo: L("explain.disabledDo"), skip: L("explain.disabledSkip"))
                FoldDetails {
                    if let email = p.accountEmail { Text(L("explain.account %@", email)) }
                    if !p.serverName.isEmpty { Text(L("explain.server %@", p.serverName)) }
                }
                // leaving it is what's suggested; disconnecting is the light-red one, its
                // consequence said above.
                twoButtons(L("dev.disconnect"), L("explain.leave"), leftKind: .danger, leftAction: {
                    store.act(["type": "disconnect"])
                    close()
                }, rightAction: close)
            case "relay_down":
                let since = store.ui.banners.first { $0.kind == "relay_down" }?.since
                head(L("explain.relayTitle"))
                facts(since: since.map { L("explain.sinceAt %@", BannerRow.sinceText($0)) },
                      impact: L("explain.relayImpact"), todo: L("explain.relayDo"), skip: L("explain.relaySkip"))
                FoldDetails {
                    Text(L("explain.relayWhy"))
                    if !p.serverURL.isEmpty || !p.serverName.isEmpty { Text(L("explain.server %@", p.serverURL.isEmpty ? p.serverName : p.serverURL)) }
                }
                twoButtons(nil, L("explain.gotIt"), rightAction: close)
            case "plugin_broken":
                let claude = Prefs(store.ui.settings).claudeVersion ?? store.ui.settings["claude_version"].string
                head(L("explain.pluginTitle"))
                facts(since: claude.map { L("explain.pluginSince %@", Self.plainVersion($0)) } ?? L("explain.pluginSinceAny"),
                      impact: L("explain.pluginImpact"), todo: L("explain.pluginDo"), skip: L("explain.pluginSkip"))
                FoldDetails {
                    kv("Claude Code", claude ?? "—")
                    kv(L("explain.pluginVersion"), store.ui.settings["plugin_version"].string ?? CoreClient.appVersion)
                    Text(L("explain.pluginWhy"))
                }
                twoButtons(L("explain.export"), L("explain.checkUpdate"), leftAction: { Diagnostics.export(store) }) {
                    update.onCheck()
                    close()
                }
            case "no_claude":
                head(L("explain.claudeTitle"))
                facts(since: L("explain.claudeSince"), impact: L("explain.claudeImpact"), todo: L("explain.claudeDo"), skip: L("explain.claudeSkip"))
                FoldDetails {
                    Text(L("explain.claudeHow"))
                    Text(L("explain.appVersion %@", CoreClient.appVersion))
                }
                // the same two buttons as the first-run screen (APD0).
                twoButtons(L("apd0.howto"), L("apd0.recheck"),
                           leftAction: { NSWorkspace.shared.open(URL(string: "https://docs.anthropic.com/en/docs/claude-code/setup")!) }) {
                    store.act(["type": "recheckClaude"])
                    close()
                }
            case "reopen":
                let tasks = store.ui.mini.tasks.filter(\.needsReopen)
                head(L("explain.reopenTitle %lld", tasks.count))
                if !tasks.isEmpty {
                    VStack(spacing: 0) {
                        ForEach(tasks) { t in
                            // which task, in which project, and where its window is when known.
                            ItemHead(project: t.project, title: t.title, titleSize: 14,
                                     line: t.inWindow.map { Text($0.whereShort) })
                                .padding(.horizontal, 14).padding(.vertical, 9)
                            if t.id != tasks.last?.id { Rectangle().fill(Color.csLine).frame(height: 1) }
                        }
                    }
                    .background(RoundedRectangle(cornerRadius: 14, style: .continuous).fill(Color.csInset))
                }
                facts(since: L("explain.reopenSince"), impact: L("explain.reopenImpact"), todo: L("explain.reopenDo"), skip: L("explain.reopenSkip"))
                FoldDetails { Text(L("explain.reopenWhy")) }
                twoButtons(nil, L("explain.gotIt"), rightAction: close)
            default:
                EmptyView()
            }
        }
    }

    /// "2.2.0 (Claude Code)" as `claude --version` prints it → "2.2.0" for a sentence.
    static func plainVersion(_ v: String) -> String {
        String(v.split(separator: " ").first ?? Substring(v))
    }

    private func head(_ title: String) -> some View {
        Text(title).font(.system(size: 17, weight: .bold)).fixedSize(horizontal: false, vertical: true)
            .accessibilityAddTraits(.isHeader)
    }

    /// The four things the banner doesn't say, each under a small grey label.
    private func facts(since: String?, impact: String, todo: String, skip: String) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            if let since { fact(L("explain.lSince"), since) }
            fact(L("explain.lImpact"), impact)
            fact(L("explain.lDo"), todo)
            fact(L("explain.lSkip"), skip)
        }
    }

    private func fact(_ label: String, _ text: String) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(label).font(.system(size: 12)).foregroundStyle(Color.csSecondary)
            Text(text).font(.system(size: 14)).foregroundStyle(Color.csText).fixedSize(horizontal: false, vertical: true)
        }
    }

    private func kv(_ k: String, _ v: String) -> some View {
        HStack { Text(k); Spacer(); Text(v).font(.system(size: 12, design: .monospaced)) }
    }
}

/// The update cards (UpdateAsk, UpdateNew, Updating, UpdateFail).
struct UpdateCard: View {
    let store: StateStore
    let update: UpdateState
    var body: some View {
        // Below the lowest version the server takes, the old one doesn't "keep working as usual".
        let minBlocked = store.ui.banners.contains { $0.kind == "min_version" }
        if update.phase != .none {
            OverlayCard(close: { if update.phase != .updating { update.dismiss() } }) {
                switch update.phase {
                case .ask:
                    Text(L("update.askTitle")).font(.system(size: 17, weight: .bold))
                    // says where "Not now" can be changed later.
                    note(L("update.askBody"))
                    twoButtons(L("update.notNow"), L("update.auto"), leftAction: { update.auto = false; update.onAuto(false); update.dismiss() }) {
                        update.auto = true
                        update.onAuto(true)
                        update.dismiss()
                    }
                case .available(let v):
                    Text(L("update.newTitle %@", v)).font(.system(size: 17, weight: .bold))
                    // how long, and that tasks in the windows keep running.
                    note(L("update.newBody %@", update.current))
                    small(L("update.laterNote"))
                    twoButtons(L("update.later"), L("update.now"), leftAction: { update.onLater(); update.dismiss() }) {
                        update.onInstall()
                    }
                case .updating:
                    // laid out as the other cards, with how far the download is.
                    Text(L("update.updating")).font(.system(size: 17, weight: .bold))
                    note(L("update.updatingBody"))
                    if let p = update.progress {
                        ProgressView(value: p).tint(Color.csOrange)
                        small(L("update.downloaded %lld", Int((p * 100).rounded())))
                    } else {
                        ProgressView().progressViewStyle(.linear).tint(Color.csOrange)
                    }
                case .failed:
                    Text(L("update.failTitle")).font(.system(size: 17, weight: .bold))
                    note(minBlocked ? L("update.failBodyMin %@", update.current) : L("update.failBody %@", update.current))
                    twoButtons(L("explain.export"), L("explain.retry"), leftAction: { Diagnostics.export(store) }) {
                        update.onCheck()
                    }
                    // a way to close it, and what not updating means.
                    if !minBlocked {
                        HStack(spacing: 8) {
                            small(L("update.skipNote"))
                            Spacer(minLength: 8)
                            Button(L("update.skip")) { update.dismiss() }
                                .buttonStyle(.plain).font(.system(size: 13, weight: .semibold)).foregroundStyle(Color.csSecondary)
                                .fixedSize()
                        }
                    }
                case .none:
                    EmptyView()
                }
            }
        }
    }
}

/// The server no longer takes this version
/// (same rules as the phone's): the whole window is this page.
struct MinVersionPage: View {
    let store: StateStore
    let min: String
    let update: UpdateState
    var body: some View {
        let p = PairingState(store.ui.setup)
        VStack(spacing: 16) {
            Image(nsImage: NSApp.applicationIconImage).resizable().frame(width: 88, height: 88)
            Text(L("minv.title")).font(.system(size: 20, weight: .bold)).accessibilityAddTraits(.isHeader)
            // whose server no longer takes it, and what works until the update (no
            // "keeps working as usual" here).
            Text(L("minv.body %@", p.serverName.isEmpty ? "OpenPeas" : p.serverName))
                .font(.system(size: 14)).foregroundStyle(Color.csSecondary).multilineTextAlignment(.center)
                .fixedSize(horizontal: false, vertical: true).frame(width: 440)
            Button(L("minv.update")) {
                update.onCheck()
                if let s = p.download("mac"), let u = URL(string: s), s.hasPrefix("https://") { NSWorkspace.shared.open(u) }
            }
            .buttonStyle(PillStyle(kind: .primary, height: 44, font: 15)).frame(minWidth: 260).fixedSize(horizontal: true, vertical: false)
            Text(L("minv.versions %@ %@", CoreClient.appVersion, min)).font(.system(size: 12)).foregroundStyle(Color.csSecondary)
        }
        .padding(.horizontal, 16)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Color.csPage.ignoresSafeArea())
        .foregroundStyle(Color.csText)
    }
}

/// "Export a problem report" (was "Export diagnostics"): a file the person picks, with no content (`exportDiagnostics`).
@MainActor
enum Diagnostics {
    static func export(_ store: StateStore) {
        let panel = NSSavePanel()
        panel.nameFieldStringValue = "OpenPeas-diagnostics.json"
        panel.allowedContentTypes = [.json]
        guard panel.runModal() == .OK, let url = panel.url else { return }
        store.act(["type": "exportDiagnostics", "path": url.path])
    }
}

/// The app menu (AppMenu board): CouchShip, Edit, Window, Help. Shown while the main window is
/// open (the app is a menu bar app otherwise).
@MainActor
enum AppMenu {
    static func install(target: AppDelegate) {
        let bar = NSMenu()
        func item(_ title: String, _ sel: Selector?, _ key: String = "", _ mods: NSEvent.ModifierFlags = .command, target t: AnyObject? = target) -> NSMenuItem {
            let i = NSMenuItem(title: title, action: sel, keyEquivalent: key)
            i.keyEquivalentModifierMask = mods
            i.target = t
            return i
        }
        let app = NSMenu(title: "OpenPeas")
        app.addItem(item(L("appmenu.about"), #selector(AppDelegate.about)))
        app.addItem(item(L("appmenu.checkUpdate"), #selector(AppDelegate.checkForUpdates)))
        app.addItem(.separator())
        app.addItem(item(L("menu.settings"), #selector(AppDelegate.settings), ","))
        // Used without a phone; greyed out once a phone is connected.
        app.addItem(item(L("appmenu.connectPhone"), #selector(AppDelegate.connectPhone)))
        app.addItem(.separator())
        app.addItem(item(L("appmenu.hide"), #selector(NSApplication.hide(_:)), "h", target: NSApp))
        app.addItem(item(L("appmenu.hideOthers"), #selector(NSApplication.hideOtherApplications(_:)), "h", [.command, .option], target: NSApp))
        app.addItem(.separator())
        app.addItem(item(L("menu.quit"), #selector(AppDelegate.quit), "q"))
        let edit = NSMenu(title: L("appmenu.edit"))
        edit.addItem(item(L("appmenu.undo"), Selector(("undo:")), "z", target: nil))
        edit.addItem(item(L("appmenu.redo"), Selector(("redo:")), "z", [.command, .shift], target: nil))
        edit.addItem(.separator())
        edit.addItem(item(L("appmenu.cut"), #selector(NSText.cut(_:)), "x", target: nil))
        edit.addItem(item(L("appmenu.copy"), #selector(NSText.copy(_:)), "c", target: nil))
        edit.addItem(item(L("appmenu.paste"), #selector(NSText.paste(_:)), "v", target: nil))
        edit.addItem(item(L("appmenu.selectAll"), #selector(NSText.selectAll(_:)), "a", target: nil))
        edit.addItem(.separator())
        edit.addItem(item(L("appmenu.find"), #selector(AppDelegate.find), "f"))
        let win = NSMenu(title: L("appmenu.window"))
        win.addItem(item(L("appmenu.minimize"), #selector(NSWindow.performMiniaturize(_:)), "m", target: nil))
        win.addItem(item(L("appmenu.zoom"), #selector(NSWindow.performZoom(_:)), "", target: nil))
        win.addItem(.separator())
        win.addItem(item(L("menu.newTask"), #selector(AppDelegate.newTask), "n"))
        win.addItem(item(L("menu.openMain"), #selector(AppDelegate.openMainAction), "o"))
        win.addItem(item(L("appmenu.close"), #selector(NSWindow.performClose(_:)), "w", target: nil))
        let help = NSMenu(title: L("appmenu.help"))
        help.addItem(item(L("appmenu.helpItem"), #selector(AppDelegate.openHelp)))
        help.addItem(item(L("appmenu.export"), #selector(AppDelegate.exportDiagnostics)))
        for (title, m) in [("OpenPeas", app), (L("appmenu.edit"), edit), (L("appmenu.window"), win), (L("appmenu.help"), help)] {
            let top = NSMenuItem(title: title, action: nil, keyEquivalent: "")
            top.submenu = m
            bar.addItem(top)
        }
        NSApp.mainMenu = bar
        NSApp.windowsMenu = win
        NSApp.helpMenu = help
    }
}
