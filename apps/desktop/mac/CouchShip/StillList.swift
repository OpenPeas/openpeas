// A list whose tasks come and go while it is looked at (the phone's
// `maintainVisibleContentPosition`): what is in sight stays where it is. Looked at from the very top, what
// comes in shows; scrolled down, what changes further up changes nothing in sight; with the pointer on a
// button, the list waits until it is off it.

import AppKit
import SwiftUI

/// The pointer on a button of a list: the list does not move under it, or the click meant for "Allow" lands
/// on what just took its place.
@MainActor @Observable
final class Hold {
    private(set) var on = false
    func over(_ h: Bool) { if on != h { on = h } }
}

extension EnvironmentValues {
    /// The list a button is in (`holdsStill`); nil where nothing moves.
    @Entry var hold: Hold? = nil
}

/// The page as it was when the pointer came onto one of its buttons, until it is off it.
struct Held: Equatable {
    private var kept: UIState?
    /// What the page draws: `now`, or what it was.
    @MainActor func state(_ now: UIState, _ hold: Hold) -> UIState { hold.on ? kept ?? now : now }
    @MainActor mutating func take(_ s: UIState, _ hold: Hold) { kept = hold.on ? s : nil }
}

/// Keeps a scrolled list where it is looked at. `rows` report where they start (`stillRow`); when the first
/// one in sight moved because of something above it, the list is scrolled by as much in the same turn.
@MainActor
final class StillList {
    weak var scroll: NSScrollView?
    private var tops: [String: CGFloat] = [:]
    /// The rows as drawn last.
    var last: [String] = []

    /// This close to the top counts as at the top.
    static let nearTop: CGFloat = 40

    var offset: CGFloat { scroll?.contentView.bounds.origin.y ?? 0 }

    /// How a change is drawn. `looks`: the rows in order, each "{id}" or "{id}|{how it looks}". In sight it
    /// makes way smoothly; further up, at once: moving and scrolling back at the same time reads as a wobble.
    func motion(_ looks: [String]) -> Animation? {
        guard offset > Self.nearTop, let i = last.indices.first(where: { $0 >= looks.count || looks[$0] != last[$0] }) ?? (looks.count > last.count ? last.count : nil)
        else { return Motion.move }
        let id = Self.id(i < last.count ? last[i] : looks[i])
        guard let top = tops[id] else { return Motion.move }
        return top < offset ? nil : Motion.move
    }

    /// The rows were laid out.
    func placed(_ now: [String: CGFloat]) {
        defer { tops = now }
        guard let scroll, offset > Self.nearTop, !tops.isEmpty else { return }
        let here = tops.filter { now[$0.key] != nil }
        guard let first = here.filter({ $0.value <= offset + 1 }).max(by: { $0.value < $1.value }) ?? here.min(by: { $0.value < $1.value }),
              let top = now[first.key] else { return }
        let by = top - first.value
        guard abs(by) > 0.5 else { return }
        scroll.contentView.scroll(to: NSPoint(x: 0, y: max(0, offset + by)))
        scroll.reflectScrolledClipView(scroll.contentView)
    }

    private static func id(_ look: String) -> String { look.split(separator: "|", maxSplits: 1).first.map(String.init) ?? look }
}

private struct RowTops: PreferenceKey {
    static let defaultValue: [String: CGFloat] = [:]
    static func reduce(value: inout [String: CGFloat], nextValue: () -> [String: CGFloat]) { value.merge(nextValue()) { $1 } }
}

/// Finds the list's scroll view.
private struct ScrollFinder: NSViewRepresentable {
    let list: StillList
    final class V: NSView {
        var list: StillList?
        override func viewDidMoveToWindow() {
            super.viewDidMoveToWindow()
            if window != nil { list?.scroll = enclosingScrollView }
        }
        override func hitTest(_ point: NSPoint) -> NSView? { nil }
    }
    func makeNSView(context: Context) -> V {
        let v = V()
        v.list = list
        return v
    }
    func updateNSView(_ v: V, context: Context) { if v.window != nil { list.scroll = v.enclosingScrollView } }
}

private let stillSpace = "still.list"

extension View {
    /// On the list inside its ScrollView: `looks` as in `StillList.motion`.
    func stillList(_ list: StillList, looks: [String]) -> some View {
        coordinateSpace(name: stillSpace)
            .background(ScrollFinder(list: list))
            .animation(list.motion(looks), value: looks)
            .onPreferenceChange(RowTops.self) { tops in MainActor.assumeIsolated { list.placed(tops) } }
            .onChange(of: looks, initial: true) { _, l in list.last = l }
    }

    /// On each row, with the id it has in `looks`.
    func stillRow(_ id: String) -> some View {
        background(GeometryReader { g in Color.clear.preference(key: RowTops.self, value: [id: g.frame(in: .named(stillSpace)).minY]) })
    }
}
