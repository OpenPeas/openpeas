// How the terminal fits the main window.
// - Only two shapes, docked and apart, nothing in between: near or overlapping the main window's left or right edge snaps to docked; apart leaves at least 60 points;
// - Docked, each side is a rounded panel with a divider in the middle; dragging it changes the widths, dragging to the end collapses it;
// - Tabs follow Chrome (its tab_drag_controller): reorder sideways; moving 15 points above or below the tab strip turns it into a window with the tab still under the mouse; dragging onto
//   another window's tab strip turns it back into a tab there at once, back and forth freely within one drag;
// - A separate window can also be put back by grabbing blank space (our blank space is bigger than a tab, so the hand grabs there naturally): when its tab strip lines up with another
//   tab strip it says "Let go to put it back", and on release all of the window's tabs merge over;
// - The main window itself must not be dragged away by the system as a title bar, or the whole window follows when dragging a tab; but isMovable cannot stay off all the time (while off, the resize area outside the window frame
//   goes too, leaving about 1 point to drag, which makes resizing hard), so it is only off while the mouse is over MouseCatcher;
// - Holding Cmd while dragging disables snapping;
// - Docking, undocking, Show less and opening all animate; during motion the text in the terminal is not re-flowed, only once when it stops;
// - Closing the terminal only collapses it, the task keeps running; for a desktop-app task the details open on the left and the terminal stays.

import AppKit
import SwiftUI

@MainActor @Observable
final class TerminalDock: NSObject, NSWindowDelegate {
    static let shared = TerminalDock()
    enum Place: String { case right, left, free, hidden }
    static let minBlock: CGFloat = 430
    static let gap: CGFloat = 12
    static let strip: CGFloat = 46
    /// How near an edge takes a window, and how far it has to be pulled to come off.
    static let catches: CGFloat = 40
    static let comesOff: CGFloat = 28
    /// Where the place it would take shows, and what stays between the two windows when apart.
    static let shows: CGFloat = 140
    static let clear: CGFloat = 60
    /// The tabs, and the part beside them to take the whole block by.
    static let tabMax: CGFloat = 190
    static let tabMin: CGFloat = 28
    static let tabGap: CGFloat = 6
    /// Chrome's: past the strip's top or bottom by this a tab is a window; a window is a tab again a little nearer.
    static let leaves: CGFloat = 15
    static let enters: CGFloat = 8
    static let grip: CGFloat = 80

    private(set) var place: Place = .right
    /// The main part's width.
    private var narrow: CGFloat = 560
    /// The block's window is held at the main window's edge: it already looks attached.
    private(set) var sticking = false
    /// A tab being dragged on a strip: how far it is from its place, and the place it would take.
    struct Tug: Equatable { var id: String; var group: Int; var x: CGFloat; var from: Int; var to: Int }
    private(set) var tug: Tug?
    /// A dragged-out window held by its empty part, its strip over another: let go and its tabs go there.
    private(set) var homing: Int?
    /// The divider is held; held past where the terminal fits: let go and it is put away.
    var held = false
    var closing = false
    /// The block keeps this width while the window opens or closes over it.
    private(set) var clip: CGFloat?
    /// The text is not laid out again while things move (TerminalBox).
    @ObservationIgnored private(set) var frozen = false
    /// Goes up when a drag ends: every place for a terminal looks whether it holds its own.
    private(set) var stamp = 0

    /// Put away because no tab was open, not by hand: it comes up again by itself
    /// with the next task started from CouchShip. By hand, only by hand.
    @ObservationIgnored private var auto = true
    /// Opened by hand with no tab open: it stays, saying what comes here.
    @ObservationIgnored private var asked = false
    /// A tab being closed whose task is in the middle of something: "Close only the tab" or "Stop the task".
    struct Shutting: Equatable { let task: String; let group: Int; let waits: Bool; var stopping = false; var failed = false }
    private(set) var shutting: Shutting?

    @ObservationIgnored private var last: Place = .right
    @ObservationIgnored private var blockWidth: CGFloat = 820
    @ObservationIgnored private var blockFrame: NSRect?
    @ObservationIgnored private var block: NSWindow?
    /// The windows dragged out, by their group.
    @ObservationIgnored private var own: [Int: NSWindow] = [:]
    /// Where the pointer is in a drag, and whether the button is up.
    @ObservationIgnored private var pointer = NSPoint.zero
    @ObservationIgnored private var up = false
    /// Put over the main window on purpose (⌘): left where it is.
    @ObservationIgnored private var loose = false
    @ObservationIgnored private var busy = false
    @ObservationIgnored private var watching = false
    @ObservationIgnored private var heldFrom: CGFloat = 560
    @ObservationIgnored weak var main: NSWindow?
    @ObservationIgnored var store: StateStore!
    @ObservationIgnored var route: MainRoute!
    /// Puts the terminals beside the main window; asked when its pages first show.
    @ObservationIgnored var attach: (() -> Void)?
    /// The divider shown between the two windows while one is held at the other.
    @ObservationIgnored private lazy var bridge: NSPanel = {
        let p = NSPanel(contentRect: .zero, styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
        p.isOpaque = false
        p.backgroundColor = .clear
        p.ignoresMouseEvents = true
        p.hasShadow = false
        let h = NSHostingView(rootView: DividerLook(hot: true))
        h.sizingOptions = []
        p.contentView = h
        return p
    }()

    /// The place a window would take, shown before it does.
    @ObservationIgnored private lazy var ghost: NSPanel = {
        let p = NSPanel(contentRect: .zero, styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
        p.isOpaque = false
        p.backgroundColor = .clear
        p.ignoresMouseEvents = true
        p.hasShadow = false
        let h = NSHostingView(rootView: RoundedRectangle(cornerRadius: 14, style: .continuous).fill(Color.csOrange.opacity(0.4))
            .overlay { RoundedRectangle(cornerRadius: 14, style: .continuous).strokeBorder(Color.csOrange, lineWidth: 3) }
            .ignoresSafeArea())
        h.sizingOptions = []
        p.contentView = h
        return p
    }()

    var docked: Bool { place == .right || place == .left }
    var lastLeft: Bool { last == .left }

    // MARK: start

    static var booted: Date {
        var t = timeval(), n = MemoryLayout<timeval>.size
        return sysctlbyname("kern.boottime", &t, &n, nil, 0) == 0 ? Date(timeIntervalSince1970: TimeInterval(t.tv_sec)) : .distantPast
    }
    func begin(main w: NSWindow, store: StateStore, route: MainRoute) {
        main = w
        self.store = store
        self.route = route
        let d = UserDefaults.standard
        if let l = d.object(forKey: "dock.left") as? Double { narrow = min(max(l, 540), 900) }
        if let b = d.object(forKey: "dock.block") as? Double { blockWidth = max(b, Self.minBlock) }
        if let f = d.string(forKey: "dock.frame") { blockFrame = NSRectFromString(f) }
        last = Place(rawValue: d.string(forKey: "dock.last") ?? "") ?? .right
        place = Place(rawValue: d.string(forKey: "dock.place") ?? "") ?? .right
        auto = d.object(forKey: "dock.auto") as? Bool ?? (place != .hidden)
        // No tab open when last looked, or the Mac restarted since (nothing runs any more): the main part
        // alone, the terminals come when there is one.
        let gone = (d.object(forKey: "dock.tabsAt") as? Date).map { $0 < Self.booted } ?? false
        if place != .hidden, gone || d.stringArray(forKey: "dock.tabs")?.isEmpty ?? true {
            last = place
            place = .hidden
            auto = true
        }
        let vis = visible(w)
        w.contentMinSize = NSSize(width: 540, height: 560)
        let width = min(docked ? mainPart + Self.gap + blockWidth : mainPart, vis.width), h = min(vis.height - 20, 860)
        w.setFrame(NSRect(x: vis.midX - width / 2, y: vis.midY - h / 2, width: width, height: h), display: true)
        loose = d.bool(forKey: "dock.loose")
        if place == .free {
            openBlock(at: blockFrame ?? NSRect(x: w.frame.maxX + Self.clear, y: w.frame.minY, width: blockWidth, height: h))
            standApart(0)
        }
        limits()
        // Checking only: what otherwise shows just while something is held (the place it would take, the grip).
        if Arg.has("-DockShow"), let b = block, place == .free {
            let r = side(b.frame, w.frame) == .right ? Place.left : .right
            showGhost(landing(r, 430, w.frame).block, under: nil)
            let f = ghost.frame
            trace("ghost \(f)", f)
        }
        // The main window carried to a terminal standing on its own takes it too.
        NotificationCenter.default.addObserver(self, selector: #selector(mainMoved), name: NSWindow.didMoveNotification, object: w)
    }

    /// The main window closed: the terminals' own windows go with it and come back with it; the tasks go on.
    func mainClosed() {
        guard main != nil else { return }
        save()
        block?.orderOut(nil)
        for w in own.values { w.orderOut(nil) }
    }
    func mainOpened() {
        guard let m = main, !m.isVisible else { return }
        if place == .free { block?.orderFront(nil) }
        for w in own.values { w.orderFront(nil) }
    }

    func save() {
        // The tests run as the same app: where they put the terminals is not where the person did.
        if ProcessInfo.processInfo.environment["XCTestConfigurationFilePath"] != nil { return }
        let d = UserDefaults.standard
        d.set(place.rawValue, forKey: "dock.place")
        d.set(last.rawValue, forKey: "dock.last")
        d.set(auto, forKey: "dock.auto")
        d.set(Double(narrow), forKey: "dock.left")
        if docked, let m = main { blockWidth = max(m.frame.width - mainPart - Self.gap, Self.minBlock) }
        d.set(Double(blockWidth), forKey: "dock.block")
        d.set(loose, forKey: "dock.loose")
        if place == .free, let f = block?.frame { d.set(NSStringFromRect(f), forKey: "dock.frame") }
    }

    /// Every page is one column beside the terminals.
    let pageMin: CGFloat = 540
    var mainPart: CGFloat {
        get { narrow }
        set { narrow = newValue }
    }

    /// The layout sweep (LayoutSweepTests) lays a page out beside the terminals, this wide, or alone.
    func pose(_ p: Place, page: CGFloat) { place = p; narrow = page }

    func pose(_ x: Shutting?) { shutting = x }

    private func limits() {
        main?.contentMinSize = NSSize(width: docked ? pageMin + Self.gap + Self.minBlock : pageMin, height: 560)
    }

    private func visible(_ w: NSWindow) -> NSRect {
        (w.screen ?? NSScreen.main)?.visibleFrame ?? NSRect(x: 0, y: 0, width: 1440, height: 860)
    }
    /// Kept on the screen, no wider than it.
    private func inside(_ r: NSRect, _ w: NSWindow) -> NSRect {
        let v = visible(w)
        var f = r
        f.size.width = min(f.width, v.width)
        f.origin.x = min(max(f.minX, v.minX), v.maxX - f.width)
        return f
    }

    private func same(_ a: NSRect, _ b: NSRect) -> Bool {
        abs(a.minX - b.minX) + abs(a.minY - b.minY) + abs(a.width - b.width) + abs(a.height - b.height) < 4
    }

    // MARK: motion

    private var still: Bool { NSWorkspace.shared.accessibilityDisplayShouldReduceMotion }

    private func freeze(_ on: Bool) {
        frozen = on
        if !on { stamp += 1 }
        if !on { for t in Terminals.shared.live { t.view.superview?.needsLayout = true } }
    }

    /// Windows gliding to their places together, slowing into them.
    private func move(_ to: [(NSWindow, NSRect)], _ seconds: Double, alpha: (NSWindow, CGFloat)? = nil, also: ((CGFloat) -> Void)? = nil) {
        let from = to.map { $0.0.frame }, a0 = alpha?.0.alphaValue ?? 1
        let was = busy
        busy = true
        defer { busy = was }
        let start = CACurrentMediaTime()
        while !still {
            let t = min((CACurrentMediaTime() - start) / seconds, 1)
            let k = CGFloat(1 - pow(1 - t, 3))
            for (i, x) in to.enumerated() { x.0.setFrame(Self.mix(from[i], x.1, k), display: true) }
            if let alpha { alpha.0.alphaValue = a0 + (alpha.1 - a0) * k }
            also?(k)
            if t >= 1 { break }
            _ = NSApp.nextEvent(matching: [], until: Date(timeIntervalSinceNow: 1.0 / 120), inMode: .eventTracking, dequeue: false)
        }
        for x in to { x.0.setFrame(x.1, display: true) }
        if let alpha { alpha.0.alphaValue = alpha.1 }
        also?(1)
    }

    private static func mix(_ a: NSRect, _ b: NSRect, _ k: CGFloat) -> NSRect {
        NSRect(x: a.minX + (b.minX - a.minX) * k, y: a.minY + (b.minY - a.minY) * k,
               width: a.width + (b.width - a.width) * k, height: a.height + (b.height - a.height) * k)
    }

    /// Everything drawn where it now belongs, before a window goes away.
    private func settleDrawing(_ ws: NSWindow?...) {
        for w in ws.compactMap({ $0 }) {
            w.contentView?.needsLayout = true
            w.layoutIfNeeded()
            w.displayIfNeeded()
        }
    }

    private func stick(_ on: Bool, _ w: NSWindow?) {
        guard sticking != on else { return }
        withAnimation(.easeOut(duration: 0.18)) { sticking = on }
        buttons(w, hidden: on, animated: true)
        w?.hasShadow = !on
        NSHapticFeedbackManager.defaultPerformer.perform(.alignment, performanceTime: .now)
    }

    private func buttons(_ w: NSWindow?, hidden: Bool, animated: Bool) {
        for k in [NSWindow.ButtonType.closeButton, .miniaturizeButton, .zoomButton] {
            guard let b = w?.standardWindowButton(k) else { continue }
            if animated, !still { b.animator().alphaValue = hidden ? 0 : 1 } else { b.alphaValue = hidden ? 0 : 1 }
        }
    }

    // MARK: attach, detach, put away

    /// Side by side rather than one above the other.
    private func level(_ f: NSRect, _ m: NSRect) -> Bool {
        min(f.maxY, m.maxY) - max(f.minY, m.minY) > 0.35 * min(f.height, m.height)
    }
    /// Which edge it is about: by the middles. Held at one, it has to be well past the middle to change.
    private func side(_ f: NSRect, _ m: NSRect, now: Place? = nil) -> Place {
        let c = f.midX - m.midX
        if now == .right { return c < -40 ? .left : .right }
        if now == .left { return c > 40 ? .right : .left }
        return c >= 0 ? .right : .left
    }
    /// How far from being flush with that edge: more outside, less than nothing over the main window.
    private func off(_ f: NSRect, _ m: NSRect, _ s: Place) -> CGFloat {
        s == .right ? f.minX - m.maxX - Self.gap : m.minX - Self.gap - f.maxX
    }

    /// Where both windows come to rest when the block joins that edge: seen before, held at, and landed on.
    private func landing(_ s: Place, _ width: CGFloat, _ m: NSRect) -> (main: NSRect, block: NSRect, whole: NSRect) {
        guard let w = main else { return (m, m, m) }
        let v = visible(w), part = max(m.width, pageMin)
        let bw = max(min(width, v.width - part - Self.gap), Self.minBlock)
        var whole = m
        whole.size.width = part + Self.gap + bw
        if s == .left { whole.origin.x = m.maxX - whole.width }
        whole = inside(whole, w)
        let rest = NSRect(x: s == .right ? whole.minX : whole.maxX - part, y: m.minY, width: part, height: m.height)
        let at = NSRect(x: s == .right ? whole.maxX - bw : whole.minX, y: m.minY, width: bw, height: m.height)
        return (rest, at, whole)
    }

    /// Both with room to see between them: the block goes out to its side of the screen, then the main
    /// window gives way, then the block gets narrower.
    private func apart(_ f: NSRect, _ m: NSRect) -> (main: NSRect, block: NSRect) {
        guard let w = main, level(f, m) else { return (m, f) }
        let s = side(f, m), v = visible(w)
        guard off(f, m, s) < Self.clear - Self.gap else { return (m, f) }
        var b = f, a = m
        if s == .right {
            b.origin.x = a.maxX + Self.clear
            if b.maxX > v.maxX {
                a.origin.x = max(a.minX - (b.maxX - v.maxX), v.minX)
                b.origin.x = a.maxX + Self.clear
                b.size.width = max(min(b.width, v.maxX - b.minX), Self.minBlock)
                b.origin.x = min(b.minX, v.maxX - b.width)
            }
        } else {
            b.origin.x = a.minX - Self.clear - b.width
            if b.minX < v.minX {
                a.origin.x = min(a.minX + (v.minX - b.minX), v.maxX - a.width)
                b.size.width = max(min(b.width, a.minX - Self.clear - v.minX), Self.minBlock)
                b.origin.x = max(a.minX - Self.clear - b.width, v.minX)
            }
        }
        return (a, b)
    }

    private func standApart(_ seconds: Double) {
        guard place == .free, !loose, let m = main, let b = block else { return }
        let to = apart(b.frame, m.frame)
        guard !same(to.main, m.frame) || !same(to.block, b.frame) else { return }
        move([(m, to.main), (b, to.block)], seconds)
    }

    private func showGhost(_ f: NSRect?, under w: NSWindow?) {
        guard let f else {
            if ghost.isVisible, ghost.alphaValue == 1 {
                NSAnimationContext.runAnimationGroup { $0.duration = 0.12; ghost.animator().alphaValue = 0 }
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.14) { [self] in if ghost.alphaValue < 0.05 { ghost.orderOut(nil) } }
            }
            return
        }
        if ghost.frame != f { ghost.setFrame(f, display: true) }
        if !ghost.isVisible || ghost.alphaValue < 1 {
            if let w { ghost.order(.below, relativeTo: w.windowNumber) } else { ghost.orderFront(nil) }
            ghost.alphaValue = 1
        }
    }

    private func showBridge(_ side: Place?, at f: NSRect? = nil) {
        guard let side, let m = f ?? main?.frame else { bridge.orderOut(nil); return }
        bridge.setFrame(NSRect(x: side == .right ? m.maxX : m.minX - Self.gap, y: m.minY, width: Self.gap, height: m.height), display: true)
        if !bridge.isVisible, let w = main { bridge.order(.below, relativeTo: w.windowNumber) }
    }

    /// The main window without the block: what is left when it comes off.
    private func alone(_ m: NSRect) -> NSRect {
        var f = m
        let w = m.width - mainPart
        if place == .left { f.origin.x += w }
        f.size.width = mainPart
        return f
    }

    /// The block becomes a window of its own in the very place it was.
    private func comeOff() {
        guard let m = main, docked else { return }
        let side = place, bw = m.frame.width - mainPart - Self.gap, rest = alone(m.frame)
        let at = NSRect(x: side == .right ? m.frame.maxX - bw : m.frame.minX, y: m.frame.minY, width: bw, height: m.frame.height)
        freeze(true)
        blockWidth = bw
        last = side
        sticking = true
        place = .free
        openBlock(at: at)
        buttons(block, hidden: true, animated: false)
        block?.hasShadow = false
        settleDrawing(block)
        m.contentMinSize = NSSize(width: pageMin, height: 560)
        m.setFrame(rest, display: true)
        showBridge(side)
        settleDrawing(m)
        limits()
    }

    /// The block's window, wherever it is, glides to the edge and becomes part of the main window.
    /// `home`: the main window's place, when it has already begun to give way.
    private func join(_ side: Place, from home: NSRect? = nil) {
        guard let m = main, let b = block, side == .right || side == .left else { return }
        freeze(true)
        stick(true, b)
        let to = landing(side, b.frame.width, home ?? m.frame)
        let far = hypot(b.frame.minX - to.block.minX, b.frame.maxY - to.block.maxY) + abs(m.frame.minX - to.main.minX)
        bridge.orderOut(nil)
        showGhost(nil, under: nil)
        move([(m, to.main), (b, to.block)], far < 24 ? 0.12 : 0.26)
        mainPart = to.main.width
        blockWidth = to.block.width
        place = side
        last = side
        loose = false
        m.setFrame(to.whole, display: true)
        settleDrawing(m)
        b.orderOut(nil)
        b.hasShadow = true
        sticking = false
        buttons(b, hidden: false, animated: false)
        m.makeKeyAndOrderFront(nil)
        limits()
        freeze(false)
        save()
    }

    /// Put away: the sessions go on. `part`: the main part's width to go back to (the divider was
    /// pulled all the way, the widths before that are the ones to keep).
    func collapse(to part: CGFloat? = nil, empty: Bool = false) {
        auto = empty || Terminals.shared.tabs(0).isEmpty
        asked = false
        if docked, let m = main {
            freeze(true)
            let from = mainPart, to = part ?? from
            blockWidth = max(m.frame.width - to - Self.gap, Self.minBlock)
            last = place
            clip = max(m.frame.width - from - Self.gap, 1)
            var rest = m.frame
            rest.size.width = to
            if place == .left { rest.origin.x = m.frame.maxX - to }
            m.contentMinSize = NSSize(width: pageMin, height: 560)
            move([(m, rest)], 0.26, also: { k in if to != from { self.mainPart = from + (to - from) * k } })
            place = .hidden
            clip = nil
            freeze(false)
        } else if place == .free, let b = block {
            last = .free
            blockFrame = b.frame
            move([], 0.16, alpha: (b, 0))
            b.orderOut(nil)
            b.alphaValue = 1
            place = .hidden
        }
        limits()
        save()
    }

    /// Back where it was.
    func reveal() {
        if place == .free { block?.deminiaturize(nil); block?.makeKeyAndOrderFront(nil); return }
        guard place == .hidden, let m = main else { return }
        if last == .free {
            place = .free
            openBlock(at: blockFrame ?? block?.frame ?? .zero)
            standApart(0)
            if let b = block { b.alphaValue = 0; move([], 0.16, alpha: (b, 1)) }
        } else {
            mainPart = max(m.frame.width, pageMin)
            let bw = max(min(blockWidth, visible(m).width - mainPart - Self.gap), Self.minBlock)
            var whole = m.frame
            whole.size.width = mainPart + Self.gap + bw
            if last == .left { whole.origin.x -= Self.gap + bw }
            freeze(true)
            clip = bw
            place = last
            move([(m, inside(whole, m))], 0.28)
            clip = nil
            freeze(false)
        }
        limits()
        save()
    }

    /// A task picked on the left: its terminal comes up, when it has one.
    func open(_ task: String) {
        guard Terminals.shared.has(task) else { return }
        // Clicking it brings its terminal to the front: this click counts as looking (the blue dot of a new result and the Home card go away)
        store?.markSeen(task)
        if let g = Terminals.shared.home(task), g != 0 { own[g]?.makeKeyAndOrderFront(nil) } else if place == .hidden { DispatchQueue.main.async { self.reveal() } }
        Terminals.shared.show(task)
    }

    /// The rail's "Terminal", ⌘J: puts it away when it is in sight, else brings it up.
    func toggle() {
        if Terminals.shared.theirs { return }
        if docked || (place == .free && block.map { !covered($0) } ?? false) { collapse() } else {
            asked = Terminals.shared.tabs(0).isEmpty
            reveal()
        }
    }

    /// Put away by hand.
    var putAway: Bool { place == .hidden && !auto }

    /// In sight only with something in it: put away with its last tab, up again with
    /// the next task started from CouchShip; put away by hand, or opened by hand while empty, it stays.
    enum Fit { case stay, away, up }
    static func fit(tabs: Int, ours: Bool, hidden: Bool, auto: Bool, asked: Bool) -> Fit {
        if tabs == 0 { return hidden || asked ? .stay : .away }
        return hidden && auto && ours ? .up : .stay
    }
    func fit() {
        let terms = Terminals.shared
        guard terms.looked, !busy, !held, !frozen, tug == nil, shutting == nil, main?.isVisible == true else { return }
        let tabs = terms.tabs(0)
        if !tabs.isEmpty { asked = false }
        switch Self.fit(tabs: tabs.count, ours: tabs.contains { terms.sessions[$0]?.ours == true }, hidden: place == .hidden, auto: auto, asked: asked && !terms.theirs) {
        case .stay: break
        case .away: DispatchQueue.main.async { self.collapse(empty: true) }
        // Nobody clicked: the keyboard, and the window in front, stay as they are.
        case .up: DispatchQueue.main.async { if terms.expected == nil { terms.quietly() }; self.reveal() }
        }
    }

    /// Something to decide came in on the left: its terminal comes to the front of the tabs when they
    /// are in sight, unless something is being written; the keyboard stays where it is.
    func follow(_ task: String) {
        let terms = Terminals.shared
        guard terms.has(task), place != .hidden, terms.home(task) == 0,
              !(NSApp.keyWindow?.firstResponder is NSTextView), !(NSApp.keyWindow?.firstResponder is ClaudeTerminalView) else { return }
        terms.quietly()
        terms.show(task)
    }

    /// A tab's "×": with its task in the middle of something it asks
    /// first; done, the tab just goes.
    func close(_ task: String) {
        let t = store.ui.mini.tasks.first { $0.id == task }
        let waits = t?.inWindow != nil || store.ui.mini.cards.contains { $0.taskId == task && $0.isOpen && $0.waitsOnYou && $0.closing != true }
        guard waits || t?.busy == true || Terminals.shared.sessions[task]?.busy == true, let g = Terminals.shared.home(task) else { closeTab(task); return }
        // The keyboard leaves the terminal: Return is for the question over it.
        NSApp.keyWindow?.makeFirstResponder(nil)
        withAnimation(Motion.move) { shutting = Shutting(task: task, group: g, waits: waits) }
    }
    /// Only the tab: the task goes on.
    func closeTab(_ task: String) {
        shutting = nil
        Terminals.shared.hide(task)
        sweep()
        fit()
    }
    func keepTab() {
        guard let x = shutting, !x.stopping else { return }
        withAnimation(Motion.move) { shutting = nil }
        if let v = Terminals.shared.terminal(Terminals.shared.group(x.group)?.shown) { v.window?.makeFirstResponder(v) }
    }
    /// The task too: `claude stop`, the conversation and the changed files are kept.
    func stopTask() {
        guard var x = shutting, !x.stopping, let id = Terminals.shared.sessions[x.task]?.id else { return }
        let cwd = Terminals.shared.sessions[x.task]?.cwd
        x.stopping = true
        x.failed = false
        shutting = x
        Task { @MainActor in
            let ok = await Task.detached { Lookup.runClaude(["stop", String(id.prefix(8))], cwd: cwd).code == 0 }.value
            guard shutting?.task == x.task else { return }
            if ok {
                closeTab(x.task)
                await Terminals.shared.look()
            } else {
                withAnimation(Motion.move) { shutting?.stopping = false; shutting?.failed = true }
            }
        }
    }

    /// Another window lies over a good part of it, or it is in the Dock.
    private func covered(_ w: NSWindow) -> Bool {
        if w.isMiniaturized || !w.isVisible { return true }
        let above = CGWindowListCopyWindowInfo([.optionOnScreenAboveWindow, .excludeDesktopElements], CGWindowID(w.windowNumber)) as? [[String: Any]] ?? []
        guard let h = NSScreen.screens.first?.frame.height else { return false }
        let f = CGRect(x: w.frame.minX, y: h - w.frame.maxY, width: w.frame.width, height: w.frame.height)
        return above.contains { x in
            guard x[kCGWindowLayer as String] as? Int == 0, let d = x[kCGWindowBounds as String] as? NSDictionary,
                  let r = CGRect(dictionaryRepresentation: d) else { return false }
            let i = r.intersection(f)
            return !i.isNull && i.width * i.height > 0.15 * f.width * f.height
        }
    }

    private func window(_ view: some View, frame: NSRect) -> NSWindow {
        let w = NSWindow(contentRect: frame, styleMask: [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView],
                         backing: .buffered, defer: false)
        w.title = L("dock.window")
        w.titleVisibility = .hidden
        w.titlebarAppearsTransparent = true
        w.isReleasedWhenClosed = false
        w.animationBehavior = .none
        w.delegate = self
        let hc = NSHostingController(rootView: view)
        hc.sizingOptions = []
        w.contentViewController = hc
        w.contentMinSize = NSSize(width: Self.minBlock, height: 320)
        w.setFrame(frame, display: true)
        return w
    }

    private func openBlock(at f: NSRect) {
        var f = f
        if f.width < 100 { f = NSRect(x: 200, y: 200, width: blockWidth, height: 700) }
        if block == nil { block = window(TerminalBlock(store: store, group: 0, free: true), frame: f) }
        block?.setFrame(f, display: true)
        if Terminals.shared.quiet { block?.orderFront(nil) } else { block?.makeKeyAndOrderFront(nil) }
    }

    /// A tab of a dragged-out window goes back to the block.
    func putBack(_ task: String) {
        Terminals.shared.move(task, to: 0, at: Terminals.shared.tabs(0).count)
        sweep()
        if place == .hidden { DispatchQueue.main.async { self.reveal() } }
    }

    /// Windows left without tabs go.
    func sweep() {
        guard !busy else { return }
        for (g, w) in own where Terminals.shared.tabs(g).isEmpty {
            own[g] = nil
            Terminals.shared.drop(g)
            w.orderOut(nil)
        }
    }

    /// The red button puts it away, never stops a task.
    func windowShouldClose(_ w: NSWindow) -> Bool {
        if let g = own.first(where: { $0.value === w })?.key {
            own[g] = nil
            Terminals.shared.merge(g)
            w.orderOut(nil)
            if place == .hidden, auto { DispatchQueue.main.async { self.reveal() } }
        } else {
            collapse()
        }
        return false
    }
    func windowDidEndLiveResize(_ n: Notification) { save() }

    // MARK: dragging

    /// Where the pointer was for this event, in screen coordinates.
    private static func point(_ e: NSEvent) -> NSPoint {
        guard let p = e.cgEvent?.location, let h = NSScreen.screens.first?.frame.height else { return NSEvent.mouseLocation }
        return NSPoint(x: p.x, y: h - p.y)
    }

    private enum Drop { case at(Place), strip(Int), clear, loose, away }

    /// The next thing the mouse does, or nil after a frame's time.
    private func step(_ also: NSEvent.EventTypeMask = []) -> NSEvent? {
        let all: NSEvent.EventTypeMask = also.union([.leftMouseDragged, .leftMouseUp])
        let e = NSApp.nextEvent(matching: all, until: Date(timeIntervalSinceNow: 1.0 / 120),
                                inMode: .eventTracking, dequeue: true)
        if let e, e.type == .leftMouseDragged || e.type == .leftMouseUp { pointer = Self.point(e) }
        if e?.type == .leftMouseUp { up = true }
        return e
    }

    /// `w` goes with the pointer until it is let go. Held at an edge it gives only a little, until it
    /// is pulled far enough; on its own it is taken by an edge it comes near or lies over. Near an
    /// edge is measured from the main window's own place (`home`): held, it may already give way.
    /// `over`: it is one tab held by the tab, group `over`'s: a strip it comes to takes it at once.
    private func carry(_ w: NSWindow, from press: NSPoint, held was: Place?, edges: Bool, over: Int?, window g: Int? = nil) -> Drop {
        var p = press, cmd = false, onto: Int?
        let size = w.frame.size, home = main?.frame ?? .zero
        let grab = NSSize(width: p.x - w.frame.minX, height: w.frame.maxY - p.y)
        func raw() -> NSRect {
            NSRect(x: p.x - grab.width, y: p.y + grab.height - size.height, width: size.width, height: size.height)
        }
        var stuck = was
        var entry = NSPoint(x: 0, y: raw().maxY)   // how far off, and how high, when an edge took it
        // Just come off, it has to get away before an edge takes it, and further before its place shows.
        var armed = was == nil, fresh = was != nil
        var rest = NSRect.zero          // what is left of the last jump, fading out
        var shown = w.frame, mainShown = home
        var tick = CACurrentMediaTime()
        let wasBusy = busy
        busy = true
        if over == nil { NSCursor.closedHand.set() }
        defer { busy = wasBusy; NSCursor.arrow.set() }
        func target() -> NSRect {
            let r = raw()
            guard let s = stuck else { return r }
            var f = landing(s, size.width, home).block
            let d = off(r, home, s), dy = r.maxY - entry.y
            let pull = d - entry.x
            f.origin.x += (s == .right ? 1 : -1) * max(min(pull * 0.24, 16), -8)
            f.origin.y += max(min(dy * 0.24, 10), -10)
            return f
        }
        func jump() {
            let t = target()
            rest = still ? .zero : NSRect(x: shown.minX - t.minX, y: shown.minY - t.minY, width: shown.width - t.width, height: shown.height - t.height)
        }
        func take(_ s: Place, _ r: NSRect) {
            stuck = s
            entry = NSPoint(x: max(off(r, home, s), 0), y: r.maxY)
            jump()
            showBridge(s, at: landing(s, size.width, home).main)
            stick(true, w)
            trace("on \(s.rawValue) d=\(Int(off(r, home, s)))", r)
        }
        func letGo(_ r: NSRect, _ why: String) {
            stuck = nil
            armed = false
            fresh = true
            jump()
            showBridge(nil)
            stick(false, w)
            trace("off \(why)", r)
        }
        while true {
            let ev = up ? nil : step(.flagsChanged)
            if let ev { cmd = ev.modifierFlags.contains(.command) }
            p = pointer
            if let over, let g = strip(at: p, besides: w), g != over {
                showGhost(nil, under: nil)
                showBridge(nil)
                if sticking { stick(false, w) }
                if edges, let m = main, m.frame != home { m.setFrame(home, display: true) }
                trace("on strip \(g)", raw())
                return .strip(g)
            }
            let r = raw()
            var ghostly: NSRect?
            if let g {
                onto = cmd ? nil : stripUnder(r, besides: w)
                if (onto == nil) != (homing == nil) {
                    withAnimation(.easeOut(duration: 0.12)) { homing = onto == nil ? nil : g }
                    w.animator().alphaValue = onto == nil ? 1 : 0.8
                    NSHapticFeedbackManager.defaultPerformer.perform(.alignment, performanceTime: .now)
                    trace(onto.map { "home to \($0)" } ?? "home no more", r)
                }
                ghostly = onto.flatMap(whole)
            }
            if onto == nil, edges, main?.isVisible == true, main?.isMiniaturized == false {
                let beside = level(r, home)
                if cmd {
                    if stuck != nil { letGo(r, "cmd") }
                    armed = true
                } else if let s = stuck {
                    let now = side(r, home, now: s), d = off(r, home, s)
                    if !beside {
                        letGo(r, "above or below")
                    } else if now != s {
                        take(now, r)
                        NSHapticFeedbackManager.defaultPerformer.perform(.alignment, performanceTime: .now)
                    } else if d > entry.x, d > -Self.catches, hypot(d - entry.x, r.maxY - entry.y) > Self.comesOff {
                        letGo(r, "d=\(Int(d)) dy=\(Int(r.maxY - entry.y))")
                    } else if abs(r.maxY - entry.y) > Self.comesOff, d > -Self.catches {
                        letGo(r, "d=\(Int(d)) dy=\(Int(r.maxY - entry.y))")
                    }
                } else {
                    let s = side(r, home), d = off(r, home, s)
                    if !beside || abs(d) > Self.catches { armed = true }
                    if !beside || d > Self.shows { fresh = false }
                    if armed, beside, d < Self.catches - 0.5 {
                        take(s, r)
                    } else if armed, !fresh, beside, d <= Self.shows {
                        ghostly = landing(s, size.width, home).block
                    }
                }
            }
            showGhost(ghostly, under: w)
            let now = CACurrentMediaTime(), k = CGFloat(exp(-(now - tick) / 0.055))
            tick = now
            rest = NSRect(x: rest.minX * k, y: rest.minY * k, width: rest.width * k, height: rest.height * k)
            let t = target()
            let next = NSRect(x: t.minX + rest.minX, y: t.minY + rest.minY, width: t.width + rest.width, height: t.height + rest.height)
            if abs(next.minX - shown.minX) + abs(next.minY - shown.minY) + abs(next.width - shown.width) + abs(next.height - shown.height) > 0.2 {
                shown = next
                w.setFrame(next, display: true)
            }
            // Held where there is no room for both, the main window gives way already.
            if edges, let m = main {
                let to = stuck.map { landing($0, size.width, home).main } ?? home
                if !same(mainShown, to) || abs(mainShown.minX - to.minX) > 0.2 {
                    mainShown = still ? to : Self.mix(mainShown, to, 1 - k)
                    if abs(mainShown.minX - to.minX) < 0.5 { mainShown = to }
                    m.setFrame(mainShown, display: true)
                }
            }
            if up { break }
        }
        showGhost(nil, under: nil)
        let r = raw()
        func done(_ what: Drop, _ name: String) -> Drop {
            trace("drop \(name) d=\(Int(off(r, home, side(r, home))))", r)
            return what
        }
        if let onto { return done(.strip(onto), "home \(onto)") }
        if let s = stuck { return done(.at(s), "at \(s.rawValue)") }
        // What was left of the last jump, and the main window's giving way, run out.
        var last: [(NSWindow, NSRect)] = []
        if w.frame != r { last.append((w, r)) }
        if edges, let m = main, m.frame != home { last.append((m, home)) }
        if !last.isEmpty { move(last, 0.14) }
        if cmd { return done(.loose, "loose") }
        guard edges, level(r, home) else { return done(.away, "away") }
        let s = side(r, home)
        if off(r, home, s) >= Self.catches - 0.5 { return done(.away, "away") }
        return armed ? done(.at(s), "at \(s.rawValue), late") : done(.clear, "clear")
    }

    /// A group's strip on the screen, and where its first tab begins.
    private func strip(_ g: Int) -> (frame: NSRect, lead: CGFloat)? {
        if g == 0, docked, let m = main?.frame {
            let bw = m.width - mainPart - Self.gap
            return (NSRect(x: place == .right ? m.maxX - bw : m.minX, y: m.maxY - Self.strip, width: bw, height: Self.strip), place == .left ? 80 : 10)
        }
        guard let w = g == 0 ? (place == .free ? block : nil) : own[g] else { return nil }
        return (NSRect(x: w.frame.minX, y: w.frame.maxY - Self.strip, width: w.frame.width, height: Self.strip), 80)
    }

    /// Every tab as wide as the next: they share what the part to drag by leaves.
    static func tabWidth(_ strip: CGFloat, _ lead: CGFloat, _ n: Int) -> CGFloat {
        guard n > 0 else { return tabMax }
        let room = strip - lead - 12 - grip - tabGap * CGFloat(n)
        return min(max(room / CGFloat(n), tabMin), tabMax)
    }

    /// The strip under the pointer, none when another of our windows lies over it there.
    private func strip(at p: NSPoint, besides w: NSWindow) -> Int? {
        for x in NSApp.orderedWindows where x !== w && x.isVisible && x.alphaValue > 0 && x !== ghost && x !== bridge {
            let g: Int? = x === main ? (docked ? 0 : nil) : x === block ? (place == .free ? 0 : nil) : own.first { $0.value === x }?.key
            if let g, let s = strip(g), s.frame.insetBy(dx: 0, dy: -Self.enters).contains(p) { return g }
            if x.frame.contains(p) { return nil }
        }
        return nil
    }

    /// The strip a window's own strip is held over, seen there: near enough in height, some of them one over the other.
    private func stripUnder(_ f: NSRect, besides w: NSWindow) -> Int? {
        for x in NSApp.orderedWindows where x !== w && x.isVisible && x.alphaValue > 0 && x !== ghost && x !== bridge {
            let g: Int? = x === main ? (docked ? 0 : nil) : x === block ? (place == .free ? 0 : nil) : own.first { $0.value === x }?.key
            guard let g, let s = strip(g)?.frame, abs(f.maxY - s.maxY) < Self.strip else { continue }
            let l = max(f.minX, s.minX), r = min(f.maxX, s.maxX)
            guard r - l > 100 else { continue }
            // Another window of ours in front, over where they meet: what can't be seen does not count.
            let at = NSPoint(x: (l + r) / 2, y: s.midY)
            let front = NSApp.orderedWindows.first { $0 !== w && $0.isVisible && $0.alphaValue > 0 && $0 !== ghost && $0 !== bridge && $0.frame.contains(at) }
            if front === x { return g }
        }
        return nil
    }

    /// The terminals a strip belongs to, on the screen.
    private func whole(_ g: Int) -> NSRect? {
        if g == 0, docked { return strip(0).map { NSRect(x: $0.frame.minX, y: main?.frame.minY ?? 0, width: $0.frame.width, height: main?.frame.height ?? 0) } }
        return g == 0 ? block?.frame : own[g]?.frame
    }

    private func begin(_ press: NSEvent, _ now: NSEvent) {
        up = false
        pointer = Self.point(now)
        stamp += 1
        commit()
    }

    /// The block by its empty part: off the main window, or about. Its tabs stay its own.
    func dragBlock(_ press: NSEvent, _ now: NSEvent) {
        begin(press, now)
        carryBlock(from: Self.point(press), over: nil)
        freeze(false)
        save()
    }

    /// A dragged-out window by its empty part.
    func dragWindow(_ g: Int, _ press: NSEvent, _ now: NSEvent) {
        begin(press, now)
        guard let w = own[g], let m = main else { return }
        freeze(true)
        let home = m.frame
        let end = carry(w, from: Self.point(press), held: nil, edges: place == .hidden, over: nil, window: g)
        if case .strip(let k) = end, let to = strip(k)?.frame {
            // Its strip slides onto the other and it is gone, its tabs there.
            move([(w, NSRect(x: w.frame.minX, y: to.maxY - w.frame.height, width: w.frame.width, height: w.frame.height))], 0.14, alpha: (w, 0))
            own[g] = nil
            withAnimation(still ? nil : .easeOut(duration: 0.2)) { Terminals.shared.merge(g, into: k) }
            w.orderOut(nil)
            (k == 0 ? (docked ? main : block) : own[k])?.makeKeyAndOrderFront(nil)
        } else {
            land(end, g, home)
        }
        homing = nil
        freeze(false)
        save()
    }

    /// The block's window goes with the pointer; the strip it ended at, when it is held by its only tab.
    @discardableResult
    private func carryBlock(from press: NSPoint, over: Int?) -> Int? {
        let side = docked ? place : nil
        if side != nil { comeOff() }
        guard let w = block, let m = main else { return nil }
        w.makeKeyAndOrderFront(nil)
        freeze(true)
        let home = m.frame
        let end = carry(w, from: press, held: side, edges: true, over: over)
        if case .strip(let g) = end { return g }
        if case .at(let s) = end { join(s, from: home); return nil }
        if case .loose = end { loose = true } else { loose = false }
        if case .clear = end { standApart(0.2) }
        w.makeKeyAndOrderFront(nil)
        return nil
    }

    /// A dragged-out window let go: at the main window's edge it becomes the block.
    private func land(_ end: Drop, _ g: Int, _ home: NSRect) {
        guard case .at(let side) = end, let w = own[g] else { return }
        let f = w.frame
        own[g] = nil
        place = .free
        Terminals.shared.merge(g)
        openBlock(at: f)
        buttons(block, hidden: true, animated: false)
        settleDrawing(block)
        w.orderOut(nil)
        join(side, from: home)
    }

    /// A tab, as in Chrome: along its strip it changes places, the others making room; off the strip
    /// it is a window at once, still held by the same spot of the same tab; over any strip it is a
    /// tab there at once. All in one go, as often as wanted. The only tab there is takes its window along.
    func dragTab(_ task: String, _ press: NSEvent, _ now: NSEvent) {
        begin(press, now)
        let terms = Terminals.shared
        guard var g = terms.home(task), let s = strip(g), let at = terms.tabs(g).firstIndex(of: task) else { return }
        let from = Self.point(press)
        let width = Self.tabWidth(s.frame.width, s.lead, terms.tabs(g).count)
        // Where on the tab it is held.
        var grab = NSPoint(x: from.x - s.frame.minX - s.lead - CGFloat(at) * (width + Self.tabGap), y: s.frame.maxY - from.y)
        var on = terms.tabs(g).count > 1
        var start: NSPoint? = from     // its window's own place still goes by where it was pressed
        var gone: [NSWindow] = []
        freeze(true)
        busy = true
        func finish() {
            busy = false
            for w in gone { w.orderOut(nil); w.alphaValue = 1; w.ignoresMouseEvents = false }
            // Never only windows dragged out: one of them is the block when the block ran empty.
            if terms.tabs(0).isEmpty, !docked, let w = own[g] ?? own.first?.value, let k = own.first(where: { $0.value === w })?.key {
                let f = w.frame
                own[k] = nil
                place = .free
                terms.merge(k)
                openBlock(at: f)
                settleDrawing(block)
                w.orderOut(nil)
            }
            sweep()
            freeze(false)
            limits()
            save()
            DispatchQueue.main.async { self.fit() }
        }
        while true {
            if on {
                if slide(task, g, grab.x) { settle(task); finish(); return }
                // Off the strip: a window like the one it left, the tab under the pointer as it was.
                let host = strip(g)?.frame ?? .zero
                let h = g == 0 ? (docked ? main?.frame.height : block?.frame.height) ?? 700 : own[g]?.frame.height ?? 700
                let left = g
                withAnimation(still ? nil : .easeOut(duration: 0.2)) { g = terms.split(task) }
                grab.x = min(max(grab.x, 8), Self.tabMax - 34)
                let w = window(TerminalBlock(store: store, group: g),
                               frame: NSRect(x: pointer.x - 80 - grab.x, y: pointer.y + grab.y - h, width: max(host.width, Self.minBlock), height: h))
                own[g] = w
                w.makeKeyAndOrderFront(nil)
                trace("tab off \(left)", w.frame)
                on = false
                start = nil
                continue
            }
            let to: Int?, w: NSWindow?
            if g == 0 {
                to = carryBlock(from: start ?? pointer, over: 0)
                w = block
                if to == nil { finish(); return }
                place = .hidden
            } else {
                guard let x = own[g], let m = main else { finish(); return }
                let home = m.frame
                let end = carry(x, from: start ?? pointer, held: nil, edges: place == .hidden, over: g)
                w = x
                if case .strip(let k) = end { to = k } else { land(end, g, home); finish(); return }
            }
            guard let k = to, let w, let s = strip(k) else { finish(); return }
            // On a strip: the window steps aside (kept until the button is up, the mouse is still its), the
            // tab is there under the pointer, the others at once in their places.
            w.alphaValue = 0
            w.ignoresMouseEvents = true
            gone.append(w)
            let n = terms.tabs(k).count + 1, step = Self.tabWidth(s.frame.width, s.lead, n) + Self.tabGap
            let i = min(max(Int(((pointer.x - s.frame.minX - s.lead - grab.x) / step).rounded()), 0), n - 1)
            var still = Transaction()
            still.disablesAnimations = true
            withTransaction(still) {
                terms.move(task, to: k, at: i)
                if g != 0 { own[g] = nil; terms.drop(g) }
                g = k
                tug = Tug(id: task, group: k, x: 0, from: i, to: i)
            }
            (k == 0 ? (docked ? main : block) : own[k])?.makeKeyAndOrderFront(nil)
            on = true
        }
    }

    /// The tab along its strip with the pointer: true when let go there, false once off it.
    private func slide(_ task: String, _ g: Int, _ grab: CGFloat) -> Bool {
        let terms = Terminals.shared
        guard let s = strip(g) else { return true }
        let tabs = terms.tabs(g)
        guard let from = tabs.firstIndex(of: task) else { return true }
        let w = Self.tabWidth(s.frame.width, s.lead, tabs.count), step = w + Self.tabGap
        var to = from
        while true {
            let p = pointer
            if p.y < s.frame.minY - Self.leaves || p.y > s.frame.maxY + Self.leaves || p.x < s.frame.minX || p.x > s.frame.maxX {
                tug = nil
                return false
            }
            let x = min(max(p.x - s.frame.minX - s.lead - min(grab, w - 8), 0), CGFloat(tabs.count - 1) * step)
            // Past the line by a little more before it changes, so it does not jump about on it.
            if abs(x - CGFloat(to) * step) > step / 2 + min(16 * w / Self.tabMax, 16) / 2 {
                to = min(max(Int((x / step).rounded()), 0), tabs.count - 1)
                NSHapticFeedbackManager.defaultPerformer.perform(.alignment, performanceTime: .now)
            }
            let t = Tug(id: task, group: g, x: x - CGFloat(from) * step, from: from, to: to)
            if tug != t { tug = t }
            if up { return true }
            _ = self.step()
        }
    }

    /// Let go on the strip: it slides into its place, and only then is the order changed.
    private func settle(_ task: String) {
        guard let t = tug, let s = strip(t.group) else { return }
        let step = Self.tabWidth(s.frame.width, s.lead, Terminals.shared.tabs(t.group).count) + Self.tabGap
        let seconds = still ? 0 : 0.14
        withAnimation(still ? nil : .easeOut(duration: seconds)) { tug?.x = CGFloat(t.to - t.from) * step }
        trace("tab \(t.from) to \(t.to) on \(t.group)", .zero)
        DispatchQueue.main.asyncAfter(deadline: .now() + seconds + 0.02) { [self] in if tug?.id == task { commit() } }
    }

    private func commit() {
        guard let t = tug else { return }
        var now = Transaction()
        now.disablesAnimations = true
        withTransaction(now) {
            if t.to != t.from { Terminals.shared.move(t.id, to: t.group, at: t.to) }
            tug = nil
        }
    }

    /// The main window by its top: the system moves it (tiling, other screens and Spaces as usual).
    func dragMain(_ press: NSEvent) {
        guard let w = main else { return }
        w.isMovable = true
        w.performDrag(with: press)
        Task { @MainActor in
            repeat { try? await Task.sleep(for: .milliseconds(30)) } while NSEvent.pressedMouseButtons & 1 == 1
            MouseCatcher.Catcher.settle(w)
        }
    }

    /// The main window carried by its own top, near a terminal standing alone or over it: the place
    /// shows, and letting go brings the terminal to it.
    @objc private func mainMoved() {
        guard !busy, !watching, place == .free, let m = main, let b = block, b.isVisible, !m.inLiveResize,
              NSEvent.pressedMouseButtons & 1 == 1 else { return }
        watching = true
        let d0 = off(b.frame, m.frame, side(b.frame, m.frame))
        Task { @MainActor in
            var near: Place?, fresh = true
            while NSEvent.pressedMouseButtons & 1 == 1 {
                let s = side(b.frame, m.frame), d = off(b.frame, m.frame, s), beside = level(b.frame, m.frame)
                if !beside || d > Self.shows || d < d0 - 6 { fresh = false }
                let cmd = NSEvent.modifierFlags.contains(.command)
                let now = !cmd && beside && !fresh && d < Self.catches - 0.5 ? s : nil
                if now != near, now != nil { NSHapticFeedbackManager.defaultPerformer.perform(.alignment, performanceTime: .now) }
                near = now
                showGhost(!cmd && beside && !fresh && d <= Self.shows ? landing(s, b.frame.width, m.frame).block : nil, under: b)
                if cmd { loose = true }
                try? await Task.sleep(for: .milliseconds(16))
            }
            watching = false
            showGhost(nil, under: nil)
            trace("main let go, \(near?.rawValue ?? "apart")", b.frame)
            if let near { DispatchQueue.main.async { self.join(near) } } else { save() }
        }
    }

    // MARK: the divider

    /// Where it stops on the way: a third, half, two thirds.
    func dragDivider(to x: CGFloat) {
        guard let total = main?.frame.width else { return }
        if !held { held = true; heldFrom = mainPart; freeze(true) }
        let least = pageMin, most = max(total - Self.gap - Self.minBlock, least)
        let stops = [1.0 / 3, 0.5, 2.0 / 3].map { total * $0 - Self.gap / 2 }.filter { $0 >= least && $0 <= most }
        var to = x
        if x > most {
            to = most + min((x - most) * 0.3, 70)
        } else if x < least {
            to = least - min((least - x) * 0.15, 14)
        } else if let s = stops.first(where: { abs($0 - x) < 24 }) {
            to = s
            if abs(mainPart - s) > 0.5 { NSHapticFeedbackManager.defaultPerformer.perform(.alignment, performanceTime: .now) }
        }
        let shut = x > most + 120
        if shut != closing {
            withAnimation(.easeOut(duration: 0.15)) { closing = shut }
            NSHapticFeedbackManager.defaultPerformer.perform(.levelChange, performanceTime: .now)
        }
        mainPart = to
    }

    func dropDivider() {
        guard let total = main?.frame.width else { return }
        let shut = closing
        held = false
        let to = min(max(mainPart, pageMin), max(total - Self.gap - Self.minBlock, pageMin))
        if shut {
            closing = false
            DispatchQueue.main.async { self.collapse(to: max(self.heldFrom, self.pageMin)) }
            return
        }
        glide(to)
    }

    func half() {
        guard let total = main?.frame.width else { return }
        freeze(true)
        glide(min(max(total / 2 - Self.gap / 2, pageMin), max(total - Self.gap - Self.minBlock, pageMin)))
    }

    private func glide(_ to: CGFloat) {
        withAnimation(still ? nil : .spring(duration: 0.28)) { mainPart = to }
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.3) { [self] in if !held, !busy { freeze(false); save() } }
    }

    /// `-DockTrace <file>`: what happened while dragging, for checking it.
    private func trace(_ what: String, _ f: NSRect) {
        guard let path = Arg.value("-DockTrace"), let h = FileHandle(forWritingAtPath: path) else { return }
        h.seekToEndOfFile()
        h.write(Data("\(what) pointer-frame \(Int(f.minX)),\(Int(f.maxY)) main \(main?.frame ?? .zero)\n".utf8))
        try? h.close()
    }
}

// MARK: - views

extension Color {
    /// What shows between the two boards.
    static let csDivider = Color(nsColor: NSColor(name: nil) { a in
        a.bestMatch(from: [.aqua, .darkAqua]) == .darkAqua ? NSColor(white: 0.04, alpha: 1)
            : NSColor(srgbRed: 0xD6 / 255, green: 0xCE / 255, blue: 0xC1 / 255, alpha: 1)
    })
}

/// The divider: a band from top to bottom with a handle in the middle, as between two apps on an iPad.
struct DividerLook: View {
    var hot = false
    var over = false
    var body: some View {
        ZStack {
            Color.csDivider
            Capsule().fill(hot ? Color.csOrange : over ? Color(white: 0.35) : Color.csFaint)
                .frame(width: hot || over ? 6 : 5, height: hot ? 64 : over ? 60 : 48)
        }
        .animation(.easeOut(duration: 0.15), value: hot)
        .animation(.easeOut(duration: 0.15), value: over)
        .ignoresSafeArea()
    }
}

/// The main window: the main part, and the terminals beside it while they are attached.
struct DockedFrame<Content: View>: View {
    let store: StateStore
    let route: MainRoute
    @ViewBuilder let content: () -> Content
    private var dock: TerminalDock { .shared }
    @State private var from: CGFloat?
    @State private var over = false

    var body: some View {
        let on = dock.docked, left = dock.place == .left
        HStack(spacing: 0) {
            if left { board; seam(-1) }
            content()
                .background(alignment: .top) {
                    // What the title bar would be, behind the main part's own things.
                    MouseCatcher(click: {}, drag: { press, _ in dock.dragMain(press) }, double: { dock.main?.performZoom(nil) })
                        .frame(height: 44)
                }
                .frame(width: on ? dock.mainPart : nil)
                .frame(maxWidth: on ? nil : .infinity, maxHeight: .infinity)
                .background(Color.csPage)
                .clipShape(corners(on ? 14 : 0, leading: left))
            if dock.place == .right { seam(1); board }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: left ? .trailing : .leading)
        .background(on ? Color.csDivider : Color.csPage)
        .onAppear { DispatchQueue.main.async { dock.attach?() } }
        .background {
            Button("") { dock.toggle() }.keyboardShortcut("j", modifiers: .command).hidden()
        }
    }

    /// The terminals' side; while the window opens or closes over it, it keeps its width.
    private var board: some View {
        let left = dock.place == .left
        return TerminalBlock(store: store, group: 0)
            .frame(width: dock.clip)
            .frame(minWidth: 0, maxWidth: .infinity, alignment: left ? .trailing : .leading)
            .clipShape(corners(14, leading: !left))
            .overlay {
                if dock.closing {
                    ZStack {
                        Color.csPage.opacity(0.82)
                        VStack(spacing: 8) {
                            Image(systemName: left ? "arrow.left.to.line" : "arrow.right.to.line").font(.system(size: 22, weight: .semibold))
                            Text(L("dock.release")).font(.system(size: 14, weight: .bold))
                        }
                        .foregroundStyle(Color.csOrangeText)
                    }
                    .clipShape(corners(14, leading: !left))
                    .transition(.opacity)
                }
            }
    }

    private func corners(_ r: CGFloat, leading: Bool) -> UnevenRoundedRectangle {
        UnevenRoundedRectangle(topLeadingRadius: leading ? r : 0, bottomLeadingRadius: leading ? r : 0,
                               bottomTrailingRadius: leading ? 0 : r, topTrailingRadius: leading ? 0 : r, style: .continuous)
    }

    private func seam(_ dir: CGFloat) -> some View {
        DividerLook(hot: dock.held, over: over)
            .frame(width: TerminalDock.gap).frame(maxHeight: .infinity)
            // Easier to take than it is wide.
            .overlay {
                Color.clear.frame(width: TerminalDock.gap + 8).contentShape(Rectangle())
                    .onHover { h in
                        guard h != over else { return }
                        over = h
                        if h { NSCursor.resizeLeftRight.push() } else { NSCursor.pop() }
                    }
                    .onTapGesture(count: 2) { dock.half() }
                    .gesture(DragGesture(minimumDistance: 2, coordinateSpace: .global)
                        .onChanged { g in
                            let start = from ?? dock.mainPart
                            from = start
                            dock.dragDivider(to: start + dir * g.translation.width)
                        }
                        .onEnded { _ in from = nil; dock.dropDivider() })
            }
            .zIndex(1)
            .accessibilityLabel(L("dock.divider"))
    }
}

/// A strip of tabs and the terminal shown: the block's (group 0), or a dragged-out window's.
struct TerminalBlock: View {
    let store: StateStore
    let group: Int
    /// The block in its own window, not in the main one.
    var free = false
    private var terms: Terminals { .shared }
    private var dock: TerminalDock { .shared }

    var body: some View {
        let tasks = store.view([.tasks]).mini.tasks
        let tabs = terms.tabs(group), shown = terms.group(group)?.shown
        // The block's window stays around hidden while attached: only the one in use holds the terminal.
        // Asked when drawing, not remembered: a window that just lost its tab is drawn once more.
        let mine = { [group, free] (id: String) in
            let d = TerminalDock.shared
            return Terminals.shared.group(group)?.shown == id && (group != 0 || (free ? d.place == .free : d.docked))
        }
        let stamp = dock.stamp
        // The window's three buttons are over the strip when it is a window's top left.
        let lights = group != 0 || (free ? !dock.sticking || dock.lastLeft : dock.place == .left)
        VStack(spacing: 0) {
            GeometryReader { g in
                let lead: CGFloat = lights ? 80 : 10
                let w = TerminalDock.tabWidth(g.size.width, lead, tabs.count)
                HStack(spacing: TerminalDock.tabGap) {
                    ForEach(Array(tabs.enumerated()), id: \.element) { i, id in
                        tab(id, tasks.first { $0.id == id }?.title ?? "Claude", at: i, width: w, on: id == shown)
                    }
                    Grip(text: L(group == 0 ? "dock.grip" : "dock.gripWindow"), home: group != 0 && dock.homing == group, drag: grip)
                }
                .padding(.leading, lead).padding(.trailing, 12)
                .frame(height: TerminalDock.strip)
            }
            .frame(height: TerminalDock.strip)
            // Around the tabs too, the window's three buttons' part included.
            .background(MouseCatcher(click: {}, drag: grip))
            .zIndex(1)
            Group {
                if let id = shown, let v = terms.terminal(id) {
                    TerminalBox(view: v, stamp: stamp, mine: { mine(id) })
                        .padding(.leading, 12).padding(.vertical, 10)
                        .background(Color(nsColor: Ground.back(terms.dark)))
                } else {
                    VStack(spacing: 14) {
                        if let id = shown, terms.has(id) {
                            Text(L("dock.lost"))
                            Button(L("dock.reconnect")) { terms.connect(id) }
                        } else if group == 0 {
                            EmptyTerminals(store: store)
                        }
                    }
                    .font(.system(size: 13)).foregroundStyle(Color.csSecondary)
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                    .background(Color.csCard)
                }
            }
            .clipShape(RoundedRectangle(cornerRadius: 16, style: .continuous))
            .padding([.horizontal, .bottom], 10)
        }
        .overlay {
            if let x = dock.shutting, x.group == group {
                CloseRunning(it: x, name: tasks.first { $0.id == x.task }?.title ?? "Claude").transition(.opacity)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Color.csPage)
        .ignoresSafeArea()
        .foregroundStyle(Color.csText)
        // The front tab's task with this window in use: a new result counts as seen (the person is looking at its terminal); with nobody there it still turns blue and goes out on return
        .modifier(SeenWhenShown(store: store, task: shown, showing: shown.map(mine) ?? false))
    }

    private func grip(_ press: NSEvent, _ now: NSEvent) {
        if group == 0 { dock.dragBlock(press, now) } else { dock.dragWindow(group, press, now) }
    }

    /// How far a tab stands from its place while one is dragged: that one with the pointer, those it
    /// passed one place over.
    private func shift(_ id: String, _ i: Int, _ step: CGFloat) -> CGFloat {
        guard let t = dock.tug, t.group == group else { return 0 }
        if t.id == id { return t.x }
        if t.from < i, i <= t.to { return -step }
        if t.to <= i, i < t.from { return step }
        return 0
    }

    private func tab(_ id: String, _ title: String, at i: Int, width: CGFloat, on: Bool) -> some View {
        let held = dock.tug?.id == id, by = shift(id, i, width + TerminalDock.tabGap)
        // Many tabs in a narrow block: the name goes first, then the cross, the tab itself stays.
        let cross = width >= 64
        return HStack(spacing: 6) {
            if width > 100 || width < 44 { Image(systemName: "terminal").font(.system(size: 11)) }
            if width >= 44 { Text(verbatim: title).lineLimit(1).truncationMode(.tail) }
            if cross {
            Spacer(minLength: 0)
            Button { group == 0 ? dock.close(id) : dock.putBack(id) } label: {
                Image(systemName: "xmark").font(.system(size: 9, weight: .bold)).frame(width: 18, height: 18).contentShape(Rectangle())
            }
            .buttonStyle(.plain).foregroundStyle(Color.csSecondary)
            .help(L(group == 0 ? "dock.closeTab" : "dock.putBack"))
            }
        }
        .font(.system(size: 12, weight: on ? .bold : .regular))
        .foregroundStyle(on ? Color.csOrangeText : Color.csText)
        .padding(.leading, cross ? 11 : 6).padding(.trailing, 6)
        .frame(width: width, height: 30)
        .background(Capsule().fill(on ? Color.csSelected : Color.csCard).shadow(color: .black.opacity(held ? 0.22 : 0), radius: 6, y: 2))
        .overlay {
            // Pressing shows it, as in Chrome; dragging begins a little later.
            MouseCatcher(click: {}, drag: { press, now in dock.dragTab(id, press, now) }, press: { terms.show(id); terms.picked(id) }, slack: 10,
                         menu: [(L("dock.closeTab"), { dock.close(id) })])
                .padding(.trailing, cross ? 28 : 0)
        }
        .offset(x: by)
        .animation(held || dock.tug == nil ? nil : .easeOut(duration: 0.2), value: by)
        .zIndex(held ? 1 : 0)
        .help(title)   // cut short on the tab
        .accessibilityElement(children: .contain)
        .accessibilityLabel(L("dock.tab %@", title))
    }
}

/// No terminal open, and "Terminal" clicked: what comes here, "Start a new task", and
/// the tasks going on in the background whose tab was closed, each a card that opens it again.
struct EmptyTerminals: View {
    let store: StateStore
    var body: some View {
        let m = TasksModel(store.view([.tasks, .cards]), now: .now)
        let waiting = Terminals.shared.unopened
        ScrollView {
            VStack(spacing: 0) {
                Text(L("dock.noneTitle")).font(.system(size: 17, weight: .bold)).foregroundStyle(Color.csText)
                VStack(spacing: 3) {
                    Text(L("dock.noneHere"))
                    if HandOver.hasClaudeApp { Text(L("dock.noneDesktop")) }
                }
                .font(.system(size: 14)).foregroundStyle(Color.csBody).multilineTextAlignment(.center)
                .fixedSize(horizontal: false, vertical: true)
                .padding(.top, 7).padding(.bottom, 14)
                Button(L("dock.noneNew")) { TerminalDock.shared.route.go("new") }
                    .buttonStyle(PillStyle(kind: .soft, height: 38, font: 14, hPad: 24)).fixedSize()
                if !waiting.isEmpty {
                    VStack(alignment: .leading, spacing: 8) {
                        Text(L("dock.unopened")).font(.system(size: 13, weight: .semibold)).foregroundStyle(Color.csSecondary).padding(.horizontal, 4)
                        ForEach(waiting, id: \.self) { id in row(id, m) }
                    }
                    .padding(.top, 26)
                }
            }
            .frame(maxWidth: 420).padding(24).frame(maxWidth: .infinity)
            .containerRelativeFrame(.vertical, alignment: .center) { h, _ in h }
        }
        .scrollBounceBehavior(.basedOnSize)
    }

    private func row(_ id: String, _ m: TasksModel) -> some View {
        let t = m.task(id), state = t.map(m.state)
        return ListRow(project: t?.project, time: Fmt.corner(t?.startedAt), dot: state?.dot, pinned: t?.pinned == true, title: t?.title ?? "Claude", line: state?.line,
                       dial: state.flatMap { $0.works ? Dial(at: $0.at, quiet: $0.quiet) : nil }, from: t) {
            RowButton(label: L("dock.openIt")) { TerminalDock.shared.open(id) }
        }
        .environment(\.onInset, true)
        .cardBox(radius: 14, fill: .csInset)
    }
}

/// "This task is still running" over the terminals whose tab is being closed.
/// Return is "Close only the tab", Esc and a click beside it leave everything as it is.
struct CloseRunning: View {
    let it: TerminalDock.Shutting
    let name: String
    private var dock: TerminalDock { .shared }
    @FocusState private var focused: Bool
    var body: some View {
        ZStack {
            Color.black.opacity(0.25).contentShape(Rectangle()).onTapGesture { dock.keepTab() }
            VStack(alignment: .leading, spacing: 0) {
                Text(L(it.waits ? "dock.waitsTitle" : "dock.runsTitle")).font(.system(size: 16, weight: .bold))
                Text(L(it.waits ? "dock.waitsBody %@" : "dock.runsBody %@", name)).font(.system(size: 14)).foregroundStyle(Color.csBody)
                    .lineSpacing(2).fixedSize(horizontal: false, vertical: true).padding(.top, 5)
                if it.failed {
                    Text(L("dock.stopFailed")).font(.system(size: 13, weight: .semibold)).foregroundStyle(Color.csRedText)
                        .fixedSize(horizontal: false, vertical: true).padding(.top, 8)
                }
                HStack(spacing: 8) {
                    if it.stopping {
                        SendPill(label: "", phase: .sending, kind: .gray, height: 38, font: 14, sendingText: L("dock.stopping"))
                    } else {
                        Button(L("dock.stopTask")) { dock.stopTask() }.buttonStyle(PillStyle(kind: .gray, height: 38, font: 14))
                    }
                    Button(L("dock.onlyTab")) { dock.closeTab(it.task) }
                        .buttonStyle(PillStyle(kind: .primary, height: 38, font: 14))
                        .keyboardShortcut(.defaultAction).disabled(it.stopping).opacity(it.stopping ? 0.45 : 1)
                }
                .padding(.top, 14)
            }
            .foregroundStyle(Color.csText)
            .padding(20).frame(maxWidth: 390)
            .background(RoundedRectangle(cornerRadius: 20, style: .continuous).fill(Color.csCard).shadow(color: .black.opacity(0.22), radius: 22, y: 8))
            .padding(16)
            .focusable().focusEffectDisabled().focused($focused)
            .onKeyPress(.escape) { dock.keepTab(); return .handled }
            .onExitCommand { dock.keepTab() }
        }
        .ignoresSafeArea()
        // The terminal under it has the keyboard: taken, or Return would go to the task.
        .onAppear { focused = true; DispatchQueue.main.async { focused = true } }
        .accessibilityAddTraits(.isModal)
    }
}

/// Beside the tabs, to take the window by: nothing to see there and no words about it
///; only, held over another strip, what letting go does.
struct Grip: View {
    let text: String
    /// Let go now and the window's tabs go to the strip under it.
    var home = false
    let drag: (NSEvent, NSEvent) -> Void
    var body: some View {
        ZStack {
            if home {
                Capsule().fill(Color.csOrange)
                HStack(spacing: 6) { Image(systemName: "arrow.down.to.line"); Text(L("dock.dropBack")).lineLimit(1) }
                    .font(.system(size: 12, weight: .semibold)).foregroundStyle(Color.csDarkText)
            }
        }
        .frame(minWidth: TerminalDock.grip - 12, maxWidth: .infinity).frame(height: 30)
        .overlay { MouseCatcher(click: {}, drag: drag) }
        .accessibilityLabel(text)
    }
}

/// A click, or a drag told from a click by a few points of movement (told with the press and the
/// movement); never moves the window itself: while the mouse is over one, its window is not movable (the tabs
/// lie where the title bar would be, and the system would carry the whole window off with a tab). Only then:
/// a window kept unmovable loses the resize band outside its frame and is hard to resize.
struct MouseCatcher: NSViewRepresentable {
    let click: () -> Void
    let drag: (NSEvent, NSEvent) -> Void
    var press: (() -> Void)? = nil
    var double: (() -> Void)? = nil
    var slack: CGFloat = 4
    /// Right click, or Control and a click.
    var menu: [(String, () -> Void)] = []
    final class Catcher: NSView {
        var it: MouseCatcher?
        override var mouseDownCanMoveWindow: Bool { false }
        /// Catchers the mouse is over; the mouse is in one window at a time.
        private static var over = 0
        private var hovered = false { didSet { if hovered != oldValue { Self.over += hovered ? 1 : -1 } } }
        /// Movable again once the mouse is off every catcher and no button is held (a drag keeps its window).
        static func settle(_ w: NSWindow?) {
            guard let w else { return }
            guard NSEvent.pressedMouseButtons & 1 == 1 else { w.isMovable = over == 0; return }
            Task { @MainActor in
                repeat { try? await Task.sleep(for: .milliseconds(30)) } while NSEvent.pressedMouseButtons & 1 == 1
                w.isMovable = over == 0
            }
        }
        override func updateTrackingAreas() {
            super.updateTrackingAreas()
            trackingAreas.forEach(removeTrackingArea)
            addTrackingArea(NSTrackingArea(rect: .zero, options: [.mouseEnteredAndExited, .activeAlways, .inVisibleRect],
                                           owner: self, userInfo: nil))
        }
        override func mouseEntered(with event: NSEvent) { hovered = true; window?.isMovable = false }
        override func mouseExited(with event: NSEvent) { hovered = false; Self.settle(window) }
        override func viewWillMove(toWindow w: NSWindow?) {
            if hovered { hovered = false; Self.settle(window) }
            super.viewWillMove(toWindow: w)
        }
        override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
        override func menu(for event: NSEvent) -> NSMenu? {
            guard let it, !it.menu.isEmpty else { return nil }
            let m = NSMenu()
            for (i, x) in it.menu.enumerated() {
                let item = NSMenuItem(title: x.0, action: #selector(pick(_:)), keyEquivalent: "")
                item.target = self; item.tag = i
                m.addItem(item)
            }
            return m
        }
        @objc private func pick(_ item: NSMenuItem) {
            if let it, it.menu.indices.contains(item.tag) { it.menu[item.tag].1() }
        }
        override func mouseDown(with event: NSEvent) {
            guard let it else { return }
            if event.modifierFlags.contains(.control), let m = menu(for: event) { NSMenu.popUpContextMenu(m, with: event, for: self); return }
            if event.clickCount == 2, let d = it.double { d(); return }
            it.press?()
            let start = event.locationInWindow
            while let e = NSApp.nextEvent(matching: [.leftMouseDragged, .leftMouseUp], until: .distantFuture, inMode: .eventTracking, dequeue: true) {
                if e.type == .leftMouseUp { it.click(); Self.settle(window); return }
                if hypot(e.locationInWindow.x - start.x, e.locationInWindow.y - start.y) > it.slack { it.drag(event, e); return }
            }
        }
        override func isAccessibilityElement() -> Bool { true }
        override func accessibilityRole() -> NSAccessibility.Role? { .button }
        override func accessibilityPerformPress() -> Bool { it?.press?(); it?.click(); return true }
    }
    func makeNSView(context: Context) -> Catcher { let v = Catcher(); v.it = self; return v }
    func updateNSView(_ v: Catcher, context: Context) { v.it = self }
}

/// The way back to the list from what is open over it.
struct WayBack: Equatable {
    let go: () -> Void
    /// Leads to the same list as long as that is there: nothing to draw again.
    static func == (a: WayBack, b: WayBack) -> Bool { true }
}

extension EnvironmentValues { @Entry var detailBack: WayBack? = nil }

/// Something opened over the list on the left; the list keeps its place under it. A task has the way back in its own
/// top line (TaskDetailView), anything else in one above it (PageBar).
struct LeftDetail<Under: View, Detail: View>: View {
    let open: Bool
    var task: String? = nil
    /// What is open when it is not a task: its name and the small line under it.
    var title = ""
    var small: String? = nil
    /// One white card; false: cards of its own on the page.
    var card = true
    let back: () -> Void
    @ViewBuilder let under: () -> Under
    @ViewBuilder let detail: () -> Detail
    var body: some View {
        ZStack(alignment: .topLeading) {
            under().opacity(open ? 0 : 1).allowsHitTesting(!open).accessibilityHidden(open)
            if open {
                VStack(alignment: .leading, spacing: 8) {
                    if task == nil { PageBar(title: title, small: small, back: back) }
                    detail()
                        .environment(\.detailBack, WayBack(go: back))
                        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
                        .background(RoundedRectangle(cornerRadius: 22, style: .continuous).fill(card ? Color.csCard : .clear))
                        .clipShape(RoundedRectangle(cornerRadius: card ? 22 : 0, style: .continuous))
                }
                .transition(Motion.page)
            }
        }
        .animation(Motion.move, value: open)
    }
}
