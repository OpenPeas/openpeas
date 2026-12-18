// The terminal is on the right, and the left has only one column. Picking an item in Today, Auto-allow, Activity log or Settings opens it in place;
// the Usage page reads from top to bottom. What used to be in the right-hand block is wrapped in `PaneScroll`: on the right it still scrolls itself, in place it scrolls with the whole page.

import SwiftUI

private struct InPlaceKey: EnvironmentKey { static let defaultValue = false }
extension EnvironmentValues {
    /// Opened in the list itself, not in a pane of its own.
    var inPlace: Bool {
        get { self[InPlaceKey.self] }
        set { self[InPlaceKey.self] = newValue }
    }
}

/// A pane's scrolling content; opened in place it is only its content, the page scrolls.
struct PaneScroll<Content: View>: View {
    @Environment(\.inPlace) private var inPlace
    @ViewBuilder let content: () -> Content
    var body: some View {
        if inPlace {
            content().frame(maxWidth: .infinity, alignment: .leading)
        } else {
            ScrollView { content().padding(26).frame(maxWidth: .infinity, alignment: .leading) }
        }
    }
}

extension View {
    /// What a row opens under itself.
    func openedInPlace() -> some View {
        environment(\.inPlace, true)
            .padding(.horizontal, 14).padding(.top, 4).padding(.bottom, 14)
            .frame(maxWidth: .infinity, alignment: .leading)
            .transition(.opacity)
    }
}

/// A small round button of a page's top line: the system's icon, a ground under it with the pointer on it.
struct RoundIcon: View {
    let symbol: String
    /// On the page's own ground: white, as the cards are.
    var onPage = false
    @State private var hover = false
    var body: some View {
        Image(systemName: symbol).font(.system(size: 14, weight: .semibold)).foregroundStyle(Color.csText)
            .frame(width: 32, height: 32).background(Circle().fill(hover ? Color.csChip : onPage ? Color.csCard : Color.csInset)).contentShape(Circle())
            .onHover { hover = $0 }
    }
}

/// The line on top of a page opened from another one (the phone's `TopBar`): the one way back
/// everywhere, the page's name beside it, a small line under that, and at the end what there is to do with it.
struct PageBar<End: View>: View {
    let title: String
    var small: String? = nil
    /// On a card, not on the page's own ground.
    var onCard = false
    /// ⌘[ goes back too, unless something over it takes it.
    var key = true
    let back: () -> Void
    @ViewBuilder var end: () -> End

    var body: some View {
        HStack(spacing: 10) {
            let b = Button(action: back) { RoundIcon(symbol: "chevron.left", onPage: !onCard) }
                .buttonStyle(.plain).accessibilityLabel(L("mini.back")).help(L("mini.back"))
            if key { b.keyboardShortcut("[", modifiers: .command) } else { b }
            VStack(alignment: .leading, spacing: 1) {
                Text(title).font(.system(size: 17, weight: .bold)).lineLimit(2).fixedSize(horizontal: false, vertical: true)
                    .accessibilityAddTraits(.isHeader)
                if let small, !small.isEmpty {
                    Text(small).font(.system(size: 12)).foregroundStyle(Color.csSecondary).lineLimit(2).fixedSize(horizontal: false, vertical: true)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            end()
        }
        .padding(.horizontal, 4).padding(.vertical, 4)
    }
}

extension PageBar where End == EmptyView {
    init(title: String, small: String? = nil, onCard: Bool = false, key: Bool = true, back: @escaping () -> Void) {
        self.init(title: title, small: small, onCard: onCard, key: key, back: back) { EmptyView() }
    }
}

/// At the end of a row that leads somewhere; opened in place it points down.
struct RowChevron: View {
    var open = false
    var body: some View {
        Image(systemName: "chevron.right").font(.system(size: 11, weight: .semibold)).foregroundStyle(Color.csFaint)
            .rotationEffect(.degrees(open ? 90 : 0))
    }
}
