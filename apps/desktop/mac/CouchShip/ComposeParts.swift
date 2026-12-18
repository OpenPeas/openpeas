// What a new task is written with, in the main window and the mini window alike:
// the settings in a line, and under it the same writing box as in a task (TasksPage `Composer`):
// the words over its whole width, then 「+」, the limit left, 「Opus 5.5 High ⌄」 and the round button.
// The model is a small system menu as Claude's own: “Default”, a model a
// line with a tick, then “Thinking depth ›”, with no prices or explanations. Also the projects to pick from.

import AppKit
import SwiftUI
import UniformTypeIdentifiers

/// The words on a button at the box's bottom: no capsule, dark words, a small chevron; a faint
/// fill under the pointer and while open (as the model corner before, 2026-11-25).
private struct CornerLabel: View {
    let text: String
    var detail: String? = nil
    var on = true
    var chevron = true
    var body: some View {
        // One Text, so a menu's label keeps the chevron after the words (a menu lays an Image of its
        // label first, 2026-12-01 screenshot: “∨ Ask every time”).
        var t = Text(verbatim: text).font(.system(size: 13, weight: .semibold)).foregroundColor(on ? Color.csText : Color.csSecondary)
        if let detail { t = t + Text(verbatim: " " + detail).font(.system(size: 13)).foregroundColor(Color.csSecondary) }
        if chevron { t = t + Text(verbatim: " ") + Text(Image(systemName: "chevron.down")).font(.system(size: 9, weight: .bold)).foregroundColor(Color.csSecondary) }
        return t.lineLimit(1).fixedSize()
    }
}

/// 「Opus 5.5 High ⌄」 and its menu: the computer's models
/// with a tick on the one in use, then the efforts right under a “Effort” heading. No “Default” any more,
/// on a new task either.
struct ModelMenu: View {
    let models: [ModelInfo]
    /// The model in use: an id from the list or a full model name; nil when not known.
    let model: String?
    let effort: String?
    /// What the corner says when the model is not one of the list (a running task's label).
    var label: String? = nil
    /// A line on top of the menu: the computer's window shows another model than the one in use.
    var note: String? = nil
    let pick: (String?, String?) -> Void
    @State private var hover = false

    static let efforts = ["low", "medium", "high", "xhigh", "max"]

    private func isOn(_ m: ModelInfo) -> Bool { model == m.id || model == m.model }

    private func tick(_ on: Bool, _ title: String, _ a: @escaping () -> Void) -> some View {
        Toggle(title, isOn: Binding(get: { on }, set: { if $0 { a() } }))
    }

    var shown: String {
        models.first(where: isOn)?.label ?? label ?? L("model.label")
    }

    var body: some View {
        Menu {
            if let note {
                Text(note)
                Divider()
            }
            ForEach(models, id: \.id) { m in tick(isOn(m), m.label) { pick(m.id, effort) } }
            // The efforts right in the menu under a “Effort” heading, one click (it took one more
            // level to see them; the same on the phone)
            Section(L("model.effort")) {
                ForEach(Self.efforts, id: \.self) { e in tick(effort == e, L("model.e_" + e)) { pick(model, e) } }
            }
        } label: {
            CornerLabel(text: shown, detail: effort.map { L("model.e_" + $0) })
        }
        .menuStyle(.borderlessButton)
        .menuIndicator(.hidden)
        .fixedSize()
        .padding(.horizontal, 7).frame(height: 26)
        .background(RoundedRectangle(cornerRadius: 7, style: .continuous).fill(hover ? Color.csChip : .clear))
        .onHover { hover = $0 }
        .help(note ?? L("model.label"))
        .accessibilityIdentifier("modelCorner")
        .accessibilityLabel(L("model.label"))
        .accessibilityValue([shown, effort.map { L("model.e_" + $0) }].compactMap { $0 }.joined(separator: " "))
    }
}

/// What else Auto (routine) asks about, folded under “Details”: the six that matter most
/// are in its own line, the rest of the list here, read only.
struct TierDetails: View {
    var body: some View {
        Menu(L("tier.details")) {
            Section(L("tier.alsoHead")) {
                ForEach([L("tier.also0"), L("tier.also1"), L("tier.also2"), L("tier.also3"), L("tier.also4"), L("tier.also5"), L("tier.also6"), L("tier.also7"), L("tier.also8")], id: \.self) { Text($0) }
            }
        }
    }
}

/// The new task's settings in one line over its writing box: “Ask every time ⌄”,
/// “Worktree” and “Plan first” (tick when on, grey when off; one click switches). A longer language
/// takes a second line.
struct TaskOptions: View {
    @Binding var form: NewTaskForm
    let state: UIState
    /// No longer called: “Official auto” is the default and picked without asking.
    let askOfficial: () -> Void
    @State private var hoverTier = false

    private var tierText: String { L("mode." + form.shownMode(state)) }

    private var tier: some View {
        Menu {
            // Claude Code's own modes, in its picker's order and by its names (Don't ask last).
            ForEach(NewTaskForm.modes, id: \.self) { m in
                Toggle(isOn: Binding(get: { form.shownMode(state) == m }, set: { if $0 { form.mode = m } })) {
                    Text(L("mode." + m)); Text(L("mode." + m + "Small"))
                }
            }
        } label: {
            CornerLabel(text: tierText)
        }
        .menuStyle(.borderlessButton).menuIndicator(.hidden).fixedSize()
        // The home page's gray pill (the buttons as everywhere else), a shade darker under the pointer.
        .padding(.horizontal, 12).frame(height: 28)
        .background(Capsule().fill(hoverTier ? Color.csChip : Color.csGray))
        .onHover { hoverTier = $0 }
        .help(L("mode.help"))
        .accessibilityLabel(L("mode.label"))
        .accessibilityValue(tierText)
    }

    private func toggle(_ title: String, on: Bool, allowed: Bool, help: String, _ flip: @escaping () -> Void) -> some View {
        ToggleWord(title: title, on: on && allowed, allowed: allowed, help: help, flip: flip)
    }

    /// The two changed most: the mode and “Worktree”; the helper and “Use Chrome”
    /// are cards over the box (`AgentChromeCards`).
    var body: some View {
        FlowLayout(spacing: 6) {
            tier
            toggle(L("new.branch"), on: form.worktree, allowed: form.worktreeAllowed(state),
                   help: form.worktreeAllowed(state) ? L("new.branchHelp") : L("new.notGitShort")) { form.worktree.toggle() }
            // “Plan first” is the Plan mode now, picked in the menu with the others.
        }
    }
}

/// The helper and “Use Chrome”: not picked often, so in the
/// main window two cards under the projects say what they are: the helper in use with its sentence and the
/// others by name, “More” laying all of them out in two columns right there (one click picks and folds it);
/// “Use Chrome” with a switch, what it means and examples, off unless switched on here. The mini window
/// has two small cards: the helper's opens the menu of them, Chrome's is its switch. An older core that
/// lists no helpers, or does not take Chrome, shows neither.
struct AgentChromeCards: View {
    @Binding var form: NewTaskForm
    let state: UIState
    var small = false
    @State private var open = false

    private var names: [String]? { state.mini.computer.agents.flatMap { $0.isEmpty ? nil : $0 } }
    private var chrome: Bool? { form.shownChrome(state) }

    /// None first, then the computer's order: (name, title, sentence).
    private func choices(_ names: [String]) -> [(name: String?, title: String, desc: String?)] {
        [(nil, L("agent.none"), L("agent.noneDesc"))] + names.map { n in
            (n, n, NewTaskForm.knownAgents.contains(n) ? L("agent.desc." + n) : nil)
        }
    }

    var body: some View {
        if names != nil || chrome != nil {
            if small { smalls } else {
                VStack(spacing: 12) {
                    if let names { agentCard(names) }
                    if let chrome { chromeCard(chrome) }
                }
            }
        }
    }

    // ------------------------------------------------------------ main window

    private func head(_ title: String, _ right: some View) -> some View {
        HStack(spacing: 8) {
            Text(title).font(.system(size: 14, weight: .bold)).foregroundStyle(Color.csText)
            Spacer(minLength: 8)
            right
        }
    }

    private func agentCard(_ names: [String]) -> some View {
        let all = choices(names)
        let now = all.first { $0.name == form.shownAgent(state) } ?? all[0]
        return VStack(alignment: .leading, spacing: 0) {
            head(L("agent.title"), Button { withAnimation(Motion.move) { open.toggle() } } label: {
                HStack(spacing: 3) {
                    Text(L(open ? "agent.fold" : "agent.more")).font(.system(size: 13))
                    Image(systemName: open ? "chevron.up" : "chevron.right").font(.system(size: 9, weight: .semibold))
                }
                .foregroundStyle(Color.csSecondary).contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("agentMore"))
            if open {
                LazyVGrid(columns: [GridItem(.flexible(), spacing: 6), GridItem(.flexible(), spacing: 6)], spacing: 6) {
                    ForEach(all, id: \.title) { c in tile(c) }
                }
                .padding(.top, 10)
            } else {
                Text(verbatim: now.title).font(.system(size: 15, weight: .bold)).foregroundStyle(Color.csText).padding(.top, 6)
                if let d = now.desc { Text(d).font(.system(size: 13)).foregroundStyle(Color.csText.opacity(0.8)).fixedSize(horizontal: false, vertical: true) }
                Text(L("agent.canPick %@", all.filter { $0.name != now.name }.map(\.title).joined(separator: " · ")))
                    .font(.system(size: 12)).foregroundStyle(Color.csFaint).fixedSize(horizontal: false, vertical: true).padding(.top, 6)
            }
        }
        .padding(.horizontal, 14).padding(.vertical, 12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(RoundedRectangle(cornerRadius: 16, style: .continuous).fill(Color.csInset))
        .contentShape(RoundedRectangle(cornerRadius: 16, style: .continuous))
        // Folded, a click anywhere on it lays them out.
        .onTapGesture { if !open { withAnimation(Motion.move) { open = true } } }
        .help(L("agent.note"))
        .accessibilityElement(children: .contain)
        .accessibilityLabel(L("agent.title"))
    }

    private func tile(_ c: (name: String?, title: String, desc: String?)) -> some View {
        let on = c.name == form.shownAgent(state)
        return Button {
            form.agent = c.name
            withAnimation(Motion.move) { open = false }
        } label: {
            VStack(alignment: .leading, spacing: 1) {
                HStack(alignment: .firstTextBaseline, spacing: 4) {
                    Text(verbatim: c.title).font(.system(size: 13, weight: .semibold)).foregroundStyle(Color.csText)
                        .lineLimit(1).truncationMode(.middle)
                    Spacer(minLength: 0)
                    if on { Image(systemName: "checkmark").font(.system(size: 10, weight: .bold)).foregroundStyle(Color.csOrangeText) }
                }
                if let d = c.desc { Text(d).font(.system(size: 12)).foregroundStyle(Color.csSecondary).fixedSize(horizontal: false, vertical: true) }
            }
            .padding(.horizontal, 10).padding(.vertical, 8)
            .frame(maxWidth: .infinity, minHeight: 52, alignment: .topLeading)
            .background(RoundedRectangle(cornerRadius: 12, style: .continuous).fill(on ? Color.csSelected : Color.csCard))
            .contentShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(on ? .isSelected : [])
        .accessibilityHint(c.desc ?? "")
    }

    private func chromeSwitch(_ on: Bool, mini: Bool = false) -> some View {
        Toggle("", isOn: Binding(get: { on }, set: { form.chrome = $0 }))
            .toggleStyle(.switch).controlSize(mini ? .mini : .small).labelsHidden()
            .accessibilityLabel(L("new.chrome"))
    }

    private func chromeCard(_ on: Bool) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            head(L("new.chrome"), chromeSwitch(on))
            Text(L("new.chromeNote")).font(.system(size: 13)).foregroundStyle(Color.csText.opacity(0.8)).fixedSize(horizontal: false, vertical: true)
            Text(L("new.chromeExample")).font(.system(size: 12)).foregroundStyle(Color.csSecondary).fixedSize(horizontal: false, vertical: true)
        }
        .padding(.horizontal, 14).padding(.vertical, 12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(RoundedRectangle(cornerRadius: 16, style: .continuous).fill(Color.csInset))
    }

    // ------------------------------------------------------------ mini window

    private func smallBox<V: View>(_ label: String, _ value: String, @ViewBuilder right: () -> V) -> some View {
        HStack(spacing: 6) {
            VStack(alignment: .leading, spacing: 0) {
                // 12, the smallest size the layout sweep takes words to be set in (e1208-mini-new took “Use Chrome” at 11 for cut, 2026-12-09).
                Text(label).font(.system(size: 12)).foregroundStyle(Color.csSecondary)
                Text(verbatim: value).font(.system(size: 13, weight: .semibold)).foregroundStyle(Color.csText).lineLimit(1).truncationMode(.middle)
            }
            Spacer(minLength: 0)
            right()
        }
        .padding(.horizontal, 11).frame(maxWidth: .infinity, minHeight: 44)
        .background(RoundedRectangle(cornerRadius: 12, style: .continuous).fill(Color.csInset))
    }

    private var smalls: some View {
        HStack(spacing: 6) {
            if let names {
                Menu {
                    ForEach(choices(names), id: \.title) { c in
                        Toggle(isOn: Binding(get: { form.shownAgent(state) == c.name }, set: { if $0 { form.agent = c.name } })) {
                            Text(verbatim: c.title)
                            if let d = c.desc { Text(d) }
                        }
                    }
                } label: {
                    smallBox(L("agent.title"), form.shownAgent(state) ?? L("agent.none")) {
                        Image(systemName: "chevron.up.chevron.down").font(.system(size: 9, weight: .semibold)).foregroundStyle(Color.csSecondary)
                    }
                    .contentShape(Rectangle())
                }
                .menuStyle(.button).buttonStyle(.plain).menuIndicator(.hidden)
                .help(L("agent.note"))
                .accessibilityLabel(L("agent.title"))
                .accessibilityValue(form.shownAgent(state) ?? L("agent.none"))
            }
            if let chrome {
                smallBox(L("new.chrome"), L(chrome ? "new.on" : "new.off")) { chromeSwitch(chrome, mini: true) }
                    .contentShape(Rectangle())
                    .onTapGesture { form.chrome = !chrome }
                    .help(L("new.chromeNote"))
            }
        }
    }
}

/// 「✓ Worktree」 on the home page's light apricot pill when on, grey 「Worktree」 on the gray one when off; one click switches it. Faded, with why on hover, when it can't be used (a folder without a
/// version history).
private struct ToggleWord: View {
    let title: String
    let on: Bool
    let allowed: Bool
    let help: String
    let flip: () -> Void
    @State private var hover = false
    var body: some View {
        Button(action: flip) {
            HStack(spacing: 4) {
                if on { Image(systemName: "checkmark").font(.system(size: 10, weight: .bold)).foregroundStyle(Color.csOrangeText) }
                Text(title).font(.system(size: 13, weight: .semibold)).foregroundStyle(on ? Color.csText : Color.csSecondary)
            }
            .lineLimit(1).fixedSize()
            .padding(.horizontal, 12).frame(height: 28)
            .background(Capsule().fill(on ? Color.csMild : hover && allowed ? Color.csChip : Color.csGray))
            .contentShape(Capsule())
        }
        .buttonStyle(.plain)
        .disabled(!allowed)
        .opacity(allowed ? 1 : 0.45)
        .onHover { hover = $0 }
        .help(help)
        .accessibilityLabel(title)
        .accessibilityValue(on ? L("new.on") : L("new.off"))
        .accessibilityHint(help)
    }
}

/// Every writing box's size: where one comes to write (a new task, an answer) three lines tall before anything is
/// written (one line in small type felt cramped), in a task one (the
/// conversation has the room); growing with the words, then scrolling in itself.
struct WriteSize {
    let font: CGFloat
    /// Between the lines, on top of the type's own.
    let leading: CGFloat
    let least: CGFloat
    let one: CGFloat
    let most: CGFloat
    /// From the box's edge to the words; what TextEditor itself adds is taken off at the sides.
    let pad: CGFloat
    let round: CGFloat
    let corner: CGFloat
    static let main = WriteSize(font: 16, leading: 4, least: 72, one: 24, most: 240, pad: 18, round: 36, corner: 24)
    static let mini = WriteSize(font: 15, leading: 3, least: 66, one: 23, most: 154, pad: 15, round: 34, corner: 20)
    static func of(_ mini: Bool) -> WriteSize { mini ? Self.mini : main }
}

/// The words of a writing box. Empty, only the cursor: the message box and a new task's box say nothing in it
///; `label` is what VoiceOver says it is. An answer of
/// one's own, a reason, a note keep a grey `hint` of what goes there.
struct WriteArea: View {
    @Binding var text: String
    let label: String
    var hint: String? = nil
    var hintInk = Color.csSecondary
    var focused: FocusState<Bool>.Binding
    /// Return (⇧Return and an input method's own are left alone, `ReturnKey`).
    let send: () -> Void
    var escape: (() -> Void)? = nil
    var id = "composer"
    /// One line high until more is written.
    var low = false
    /// ⌘V with a picture or files on the clipboard: they go beside the words. nil: this box
    /// takes words only.
    var paste: (([URL]) -> Void)? = nil
    @Environment(\.miniType) private var mini

    var body: some View {
        let z = WriteSize.of(mini)
        ZStack(alignment: .topLeading) {
            if text.isEmpty, let hint {
                Text(hint).font(.system(size: z.font)).foregroundStyle(hintInk)
                    .padding(.leading, 5).lineLimit(low ? 1 : 2).allowsHitTesting(false).accessibilityHidden(true)
            }
            TextEditor(text: $text)
                .font(.system(size: z.font)).lineSpacing(z.leading).scrollContentBackground(.hidden)
                .frame(minHeight: low ? z.one : z.least, maxHeight: z.most, alignment: .top).fixedSize(horizontal: false, vertical: true)
                .focused(focused)
                .background { if let paste { PasteCatcher(take: paste) } }
                .accessibilityIdentifier(id).accessibilityLabel(label)
                .onKeyPress(.return, phases: .down) { p in
                    guard ReturnKey.sends(p) else { return .ignored }
                    send()
                    return .handled
                }
                .onKeyPress(.escape) {
                    guard let escape else { return .ignored }
                    escape()
                    return .handled
                }
        }
    }
}

/// Files put beside the words, in a new task and in a task alike: picked with 「+」, dropped, or pasted.
enum Picked {
    static func isPicture(_ u: URL) -> Bool { UTType(filenameExtension: u.pathExtension)?.conforms(to: .image) == true }

    /// Adds each once; what could not be taken is said (a folder, over the core's 100 MB).
    static func add(_ urls: [URL], to files: inout [URL]) -> String? {
        var bad: String?
        for u in urls where !files.contains(u) {
            let v = try? u.resourceValues(forKeys: [.isDirectoryKey, .fileSizeKey])
            if v?.isDirectory == true { bad = L("new.fileFolder %@", u.lastPathComponent) }
            else if (v?.fileSize ?? 0) > 100 * 1024 * 1024 { bad = L("new.fileBig %@", u.lastPathComponent) }
            else { files.append(u) }
        }
        return bad
    }

    /// What ⌘V puts beside the words: files copied in the Finder, else a picture (a screenshot, one copied in a browser)
    /// kept as a PNG of its own in `dir`. Nothing when there are words on the clipboard: those are pasted as always.
    static func pasted(_ pb: NSPasteboard, dir: URL = FileManager.default.temporaryDirectory.appendingPathComponent("couchship-pasted"),
                       now: Date = Date()) -> [URL] {
        if let u = pb.readObjects(forClasses: [NSURL.self], options: [.urlReadingFileURLsOnly: true]) as? [URL], !u.isEmpty { return u }
        guard pb.string(forType: .string) == nil else { return [] }
        let png = pb.data(forType: .png)
            ?? pb.data(forType: .tiff).flatMap { NSBitmapImageRep(data: $0)?.representation(using: .png, properties: [:]) }
        guard let png, !png.isEmpty else { return [] }
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX")
        f.dateFormat = "yyyyMMdd-HHmmss-SSS"
        let u = dir.appendingPathComponent("pasted-\(f.string(from: now)).png")
        do {
            try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
            try png.write(to: u)
        } catch { return [] }
        return [u]
    }
}

/// Behind a writing box: ⌘V while it is being written in, with a picture or files on the clipboard, gives them to `take`;
/// anything else on the clipboard is pasted by the box itself. (The system's text box takes only words.)
struct PasteCatcher: NSViewRepresentable {
    let take: ([URL]) -> Void

    final class Spot: NSView {
        var take: ([URL]) -> Void = { _ in }
        private var monitor: Any?

        override func viewDidMoveToWindow() {
            super.viewDidMoveToWindow()
            if let m = monitor { NSEvent.removeMonitor(m); monitor = nil }
            guard window != nil else { return }
            monitor = NSEvent.addLocalMonitorForEvents(matching: .keyDown) { [weak self] e in
                let cmdV = e.modifierFlags.intersection([.command, .shift, .option, .control]) == .command
                    && e.charactersIgnoringModifiers == "v"
                guard cmdV, let self, let w = self.window, e.window === w, self.writing(in: w) else { return e }
                let got = Picked.pasted(.general)
                guard !got.isEmpty else { return e }
                self.take(got)
                return nil
            }
        }

        /// The box in front of this view is the one being written in.
        private func writing(in w: NSWindow) -> Bool {
            guard let t = w.firstResponder as? NSTextView else { return false }
            return t.convert(t.visibleRect, to: nil).insetBy(dx: 1, dy: 1).intersects(convert(bounds, to: nil))
        }
    }

    func makeNSView(context: Context) -> Spot { Spot() }
    func updateNSView(_ v: Spot, context: Context) { v.take = take }
    static func dismantleNSView(_ v: Spot, coordinator: ()) { v.removeFromSuperview() }
}

/// What was put beside the words, under them until it is sent: pictures as square thumbnails to open large, other files
/// by name (as on the phone); each can be taken off.
struct PickedFiles: View {
    @Binding var files: [URL]
    /// The picture open large: its place among the pictures.
    @State private var viewing: Int?

    var body: some View {
        FlowLayout(spacing: 8) { ForEach(files, id: \.self) { u in Picked.isPicture(u) ? AnyView(thumb(u)) : AnyView(chip(u)) } }
            .sheet(isPresented: Binding(get: { viewing != nil }, set: { if !$0 { viewing = nil } })) {
                PictureViewer(pictures: pictures, at: viewing ?? 0, remove: { v in files.removeAll { $0 == v } }, close: { viewing = nil })
            }
    }

    private var pictures: [URL] { files.filter(Picked.isPicture) }

    /// A picture picked: a square thumbnail, its small × at the corner; clicked, it opens large.
    private func thumb(_ u: URL) -> some View {
        Button { viewing = pictures.firstIndex(of: u) } label: {
            Group {
                if let img = NSImage(contentsOf: u) { Image(nsImage: img).resizable().scaledToFill() }
                else { Image(systemName: "photo").font(.system(size: 18)).foregroundStyle(Color.csSecondary) }
            }
            .frame(width: 56, height: 56)
            .background(Color.csInset)
            .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 10, style: .continuous).strokeBorder(Color.csLine, lineWidth: 0.5))
        }
        .buttonStyle(.plain)
        .help(u.lastPathComponent)
        .accessibilityLabel(L("picked.open"))
        .overlay(alignment: .topTrailing) {
            Button { files.removeAll { $0 == u } } label: {
                Image(systemName: "xmark.circle.fill").font(.system(size: 16)).symbolRenderingMode(.palette)
                    .foregroundStyle(Color.white, Color.black.opacity(0.55))
                    .frame(width: 24, height: 24).contentShape(Rectangle())
            }
            .buttonStyle(.plain).offset(x: 7, y: -7).accessibilityLabel(L("new.fileRemove %@", u.lastPathComponent))
        }
        .padding(.top, 6).padding(.trailing, 6)
    }

    private func chip(_ u: URL) -> some View {
        HStack(spacing: 5) {
            Image(systemName: "doc").font(.system(size: 11))
            Text(u.lastPathComponent).font(.system(size: 12, weight: .semibold)).lineLimit(1).truncationMode(.middle).frame(maxWidth: 220)
                .fixedSize()
            Button { files.removeAll { $0 == u } } label: {
                Image(systemName: "xmark").font(.system(size: 9, weight: .bold)).foregroundStyle(Color.csSecondary)
                    .frame(width: 20, height: 26).contentShape(Rectangle())
            }
            .buttonStyle(.plain).accessibilityLabel(L("new.fileRemove %@", u.lastPathComponent))
        }
        .padding(.leading, 9).padding(.trailing, 3).frame(height: 26)
        .background(RoundedRectangle(cornerRadius: 8, style: .continuous).fill(Color.csInset))
        .help(u.path)
    }
}

/// The white box the words and the small buttons are in, the same for a new task and in a task: a thin line round it,
/// no shadow (the task's page under it is white too).
struct WriteBoxLook: ViewModifier {
    @Environment(\.miniType) private var mini
    func body(content: Content) -> some View {
        let z = WriteSize.of(mini), shape = RoundedRectangle(cornerRadius: z.corner, style: .continuous)
        content
            .padding(.horizontal, z.pad - 5).padding(.top, z.pad - 2).padding(.bottom, z.pad - 5)
            .background(shape.fill(Color.csCard))
            .overlay(shape.strokeBorder(Color.csDotGray.opacity(0.5), lineWidth: 1))
            .contentShape(shape)
    }
}

/// An own answer, a reason, a note: the same words in a quiet inset.
struct WriteInset: ViewModifier {
    @Environment(\.miniType) private var mini
    @Environment(\.onInset) private var onInset
    func body(content: Content) -> some View {
        let z = WriteSize.of(mini)
        content.padding(.horizontal, z.pad - 9).padding(.vertical, 12)
            .background(RoundedRectangle(cornerRadius: 16, style: .continuous).fill(onInset ? Color.csCard : .csInset))
    }
}

/// A few words in settings: a name, an address.
struct ShortField: ViewModifier {
    var bad = false
    func body(content: Content) -> some View {
        let shape = RoundedRectangle(cornerRadius: 12, style: .continuous)
        content.textFieldStyle(.plain).font(.system(size: 15)).padding(.horizontal, 13).frame(height: 40)
            .background(shape.fill(Color.csCard)).overlay(shape.strokeBorder(bad ? Color.csRed : Color.csFaint.opacity(0.45), lineWidth: 1))
    }
}

/// 「+」 in a writing box: the system's, no ground under it until the pointer is on it.
struct PlusButton: View {
    let help: String
    let act: () -> Void
    @State private var hover = false
    @Environment(\.miniType) private var mini
    var body: some View {
        let d = WriteSize.of(mini).round
        Button(action: act) {
            Image(systemName: "plus").font(.system(size: 17, weight: .medium)).foregroundStyle(Color.csBody)
                .frame(width: d, height: d).background(Circle().fill(hover ? Color.csChip : .clear)).contentShape(Circle())
        }
        .buttonStyle(.plain).onHover { hover = $0 }.accessibilityLabel(L("composer.attach")).help(help)
    }
}

/// Return in a writing box sends; ⇧Return is a new line, and a Return that ends what an input method
/// is composing stays the input method's.
enum ReturnKey {
    @MainActor static func sends(_ p: KeyPress) -> Bool {
        if p.modifiers.contains(.shift) { return false }
        return (NSApp.keyWindow?.firstResponder as? NSTextView)?.hasMarkedText() != true
    }
}

/// A new task's settings and its writing box, the box a task has too. What is picked with 「+」 or
/// dropped on it is listed under the words until it is sent.
struct NewTaskBox: View {
    enum Phase { case writing, sending, started }
    @Binding var form: NewTaskForm
    let state: UIState
    let phase: Phase
    /// Each refused start: the round button shakes once.
    let fails: Int
    let writing: FocusState<Bool>.Binding
    /// “Official auto” asks first.
    let askOfficial: () -> Void
    let send: () -> Void
    /// Sent and the computer has not answered yet: after 5 seconds “Still sending…”, not red.
    var askedAt: Date? = nil
    @State private var badFile: String?
    @Environment(\.miniType) private var mini

    private var can: Bool { form.canSend(state) && phase == .writing }
    private var wordsOnly: Bool { !form.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            TaskOptions(form: $form, state: state, askOfficial: askOfficial).padding(.horizontal, 5)
            if let badFile { note(badFile) }
            else if wordsOnly, form.picked(state)?.exists != true { note(L("new.needProject")) }
            if let askedAt {
                TimelineView(.periodic(from: .now, by: 1)) { tl in
                    if tl.date.timeIntervalSince(askedAt) >= Receipt.slowAfter {
                        Text(L("send.slow")).font(.system(size: 12, weight: .semibold)).foregroundStyle(Color.csSecondary)
                            .padding(.horizontal, 12).transition(.opacity)
                    }
                }
            }
            box
        }
        .disabled(phase != .writing)
        .animation(Motion.move, value: form.files)
        .animation(Motion.move, value: badFile)
    }

    private func note(_ t: String) -> some View {
        Text(t).font(.system(size: 12, weight: .semibold)).foregroundStyle(Color.csRedText)
            .fixedSize(horizontal: false, vertical: true).padding(.horizontal, 12).transition(.opacity)
    }

    private var box: some View {
        VStack(alignment: .leading, spacing: 8) {
            WriteArea(text: $form.text, label: L("new.label"), focused: writing, send: { if can { send() } },
                      paste: { badFile = form.add($0) })
            if !form.files.isEmpty { PickedFiles(files: $form.files) }
            HStack(spacing: 6) {
                PlusButton(help: L("new.attachHelp")) { pickFiles() }
                // No “Quota left” here any more; the model and effort that will be used.
                Spacer(minLength: 0)
                if let models = state.mini.computer.models, !models.isEmpty {
                    let shown = form.shownModel(state)
                    ModelMenu(models: models, model: shown.model, effort: shown.effort) { m, e in
                        // Another model: its own usual effort, not the one shown for the last
                        // (as on the phone); the same model: the effort picked.
                        if m != shown.model {
                            form.model = m
                            form.effort = nil
                        } else {
                            form.model = m
                            form.effort = e
                        }
                    }
                }
                round
            }
        }
        .modifier(WriteBoxLook())
        .onTapGesture { writing.wrappedValue = true }
        .onDrop(of: [.fileURL], isTargeted: nil) { items in
            for i in items { _ = i.loadObject(ofClass: URL.self) { u, _ in if let u { Task { @MainActor in badFile = form.add([u]) } } } }
            return true
        }
    }

    private func pickFiles() {
        let p = NSOpenPanel()
        p.allowsMultipleSelection = true
        p.canChooseDirectories = false
        if p.runModal() == .OK { badFile = form.add(p.urls) }
    }

    /// The round button: sends; turning while it starts, a green tick once it did.
    @ViewBuilder private var round: some View {
        switch phase {
        case .sending:
            OrangeWheel(size: 15).frame(width: WriteSize.of(mini).round, height: WriteSize.of(mini).round).background(Circle().fill(Color.csOrange))
                .accessibilityElement().accessibilityLabel(L("new.opening")).help(L("new.opening"))
        case .started:
            RoundGlyph(symbol: "checkmark", size: 15, fg: .csOkFg, bg: .csOkBg)
                .accessibilityElement().accessibilityLabel(L("new.started"))
        case .writing:
            Button { if can { send() } } label: {
                RoundGlyph(symbol: "arrow.up", size: 16, fg: can ? .csDarkText : .csFaint, bg: can ? .csOrange : .csChip)
            }
            .buttonStyle(.plain).disabled(!can)
            .keyboardShortcut(.return, modifiers: .command)
            .accessibilityLabel(L("bar.send"))
            .help(can ? L("bar.send") : L(wordsOnly ? "new.needProject" : "new.needText"))
            .shakeOnFail(fails)
        }
    }
}

/// The projects a new task can be done in, all laid out, one click picks;
/// the folders that are gone last, then “New folder…” and “Choose another folder…”.
struct ProjectRows: View {
    let store: StateStore
    @Binding var form: NewTaskForm
    /// A folder could not be made: why.
    let failed: (String) -> Void
    /// Picked: back to writing.
    let picked: () -> Void

    var body: some View {
        let s = store.ui
        let all = s.offered(form.project)
        VStack(spacing: 0) {
            ForEach(all) { p in
                row(p, s, sameName: all.filter { $0.name == p.name }.count > 1)
                line
            }
            folderButton(L("new.newFolder")) { newFolder(s) }
            line
            folderButton(L("new.chooseFolder")) { chooseFolder(s) }
        }
        .background(Color.csInset)
        .clipShape(RoundedRectangle(cornerRadius: 16, style: .continuous))
    }

    private var line: some View { Rectangle().fill(Color.csChip).frame(height: 1) }

    private func row(_ p: ProjectInfo, _ s: UIState, sameName: Bool) -> some View {
        let on = form.project == p.id
        // Running now, as Home's “Running”: not every task ever begun there (e.g. “640 working”).
        let running = s.mini.tasks.filter { $0.project == p.name && $0.busy }.count
        // That, else when it was last used.
        let right: String = !p.exists ? L("new.gone") : running > 0 ? L("tasks.projectDoing %lld", running) : Fmt.when(p.lastUsed) ?? ""
        // The path only where the name alone does not say which one.
        let under = [sameName ? (p.path as NSString).abbreviatingWithTildeInPath : nil,
                     p.exists && !p.git ? L("new.noWorktree") : nil].compactMap { $0 }
        let noWorktree = L("new.noWorktree")
        return Button { form.project = p.id; picked() } label: {
            HStack(spacing: 10) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(Fmt.project(p.name)).font(.system(size: 14, weight: .semibold)).foregroundStyle(p.exists ? Color.csText : Color.csSecondary)
                        .lineLimit(1).truncationMode(.middle).help(p.name)
                    ForEach(under, id: \.self) { u in
                        // A path may lose its middle; the sentence takes a second line.
                        Text(u).font(.system(size: 12)).foregroundStyle(Color.csSecondary).lineLimit(u == noWorktree ? nil : 1)
                            .truncationMode(.middle).fixedSize(horizontal: false, vertical: true)
                    }
                }
                Spacer(minLength: 8)
                Text(right).font(.system(size: 12)).foregroundStyle(p.exists ? Color.csSecondary : Color.csRedText).fixedSize()
                if on { Image(systemName: "checkmark").font(.system(size: 13, weight: .bold)).foregroundStyle(Color.csOrangeText).accessibilityHidden(true) }
            }
            .padding(.horizontal, 14).padding(.vertical, under.isEmpty ? 0 : 8).frame(minHeight: 44)
            .background(on ? Color.csSelected : .clear)
            .contentShape(Rectangle())
        }
        .buttonStyle(AsDrawn())   // a folder that is gone stays readable: no system dimming
        .disabled(!p.exists)
        .help(p.exists ? (p.path as NSString).abbreviatingWithTildeInPath : L("new.goneHelp"))
        .accessibilityAddTraits(on ? .isSelected : [])
        .accessibilityHint(p.exists ? "" : L("new.goneHelp"))
        .id(p.id)
    }

    private func folderButton(_ title: String, _ a: @escaping () -> Void) -> some View {
        Button(action: a) {
            Text(title).font(.system(size: 14, weight: .semibold)).foregroundStyle(Color.csOrangeText)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.horizontal, 14).frame(height: 44).contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }

    /// Where a new folder goes first: the folder most of the projects are in.
    private func usualParent(_ s: UIState) -> URL? {
        let parents = s.offered().filter(\.exists).map { ($0.path as NSString).deletingLastPathComponent }
        let counts = Dictionary(parents.map { ($0, 1) }, uniquingKeysWith: +)
        return parents.max { counts[$0, default: 0] < counts[$1, default: 0] }.map { URL(fileURLWithPath: $0) }
    }

    /// “Choose another folder…”: any folder (the panel can make one too); it becomes a project and is picked.
    private func chooseFolder(_ s: UIState) {
        let o = NSOpenPanel()
        o.canChooseDirectories = true
        o.canChooseFiles = false
        o.canCreateDirectories = true
        o.prompt = L("new.choosePrompt")
        o.directoryURL = usualParent(s)
        if o.runModal() == .OK, let u = o.url { add(u.path) }
    }

    /// “New folder…”: a name and a place, the folder is made here and picked.
    private func newFolder(_ s: UIState) {
        let o = NSSavePanel()
        o.title = L("new.newFolderTitle")
        o.message = L("new.newFolderTitle")
        o.prompt = L("new.newFolderCreate")
        o.nameFieldLabel = L("new.newFolderName")
        o.canCreateDirectories = true
        o.directoryURL = usualParent(s)
        guard o.runModal() == .OK, let u = o.url else { return }
        var dir: ObjCBool = false
        if !(FileManager.default.fileExists(atPath: u.path, isDirectory: &dir) && dir.boolValue) {
            do { try FileManager.default.createDirectory(at: u, withIntermediateDirectories: false) } catch {
                failed(L("new.newFolderFail %@", error.localizedDescription))
                return
            }
        }
        add(u.path)
    }

    private func add(_ path: String) {
        Task {
            let body = try? JSONSerialization.data(withJSONObject: ["type": "addProject", "path": path])
            let r = try? await store.client.action(json: body ?? Data())
            if let id = r?["project_id"] as? String { form.project = id; picked() }
        }
    }
}

/// A button that looks exactly as its label is drawn, also while it can't be clicked.
private struct AsDrawn: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View { configuration.label.opacity(configuration.isPressed ? 0.7 : 1) }
}

/// Pictures picked for a new task, large: ← → or the arrow keys go to the
/// others, “Remove this one” takes one out, Esc closes.
struct PictureViewer: View {
    let pictures: [URL]
    @State var at: Int
    let remove: (URL) -> Void
    let close: () -> Void
    @State private var left: [URL] = []

    init(pictures: [URL], at: Int, remove: @escaping (URL) -> Void, close: @escaping () -> Void) {
        self.pictures = pictures
        _at = State(initialValue: at)
        self.remove = remove
        self.close = close
        _left = State(initialValue: pictures)
    }

    var body: some View {
        let i = min(at, max(0, left.count - 1))
        VStack(spacing: 12) {
            HStack {
                Text(left.count > 1 ? "\(i + 1) / \(left.count)" : " ").font(.system(size: 13, weight: .semibold)).foregroundStyle(Color.csSecondary)
                Spacer()
                Button(L("mini.hintOk"), action: close).keyboardShortcut(.cancelAction)
            }
            HStack(spacing: 10) {
                Button { at = max(0, i - 1) } label: { Image(systemName: "chevron.left").font(.system(size: 18, weight: .semibold)).frame(width: 32, height: 44) }
                    .buttonStyle(.plain).disabled(i == 0).keyboardShortcut(.leftArrow, modifiers: [])
                Group {
                    if left.indices.contains(i), let img = NSImage(contentsOf: left[i]) { Image(nsImage: img).resizable().scaledToFit() }
                    else { Image(systemName: "photo").font(.system(size: 40)).foregroundStyle(Color.csSecondary) }
                }
                .frame(width: 640, height: 460)
                Button { at = min(left.count - 1, i + 1) } label: { Image(systemName: "chevron.right").font(.system(size: 18, weight: .semibold)).frame(width: 32, height: 44) }
                    .buttonStyle(.plain).disabled(i >= left.count - 1).keyboardShortcut(.rightArrow, modifiers: [])
            }
            Button(role: .destructive) {
                guard left.indices.contains(i) else { return }
                let u = left.remove(at: i)
                remove(u)
                if left.isEmpty { close() } else { at = min(i, left.count - 1) }
            } label: { Label(L("picked.remove"), systemImage: "trash") }
        }
        .padding(20)
    }
}
