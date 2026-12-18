// Waking the clone is drawn to the finished drawings (docs/clone-contacts/mockups/clone/project/Mac*.dc.html, 1000 by 680), number
// for number, not with the app's own buttons and cards; looked at in the real window (CloneLookTests), breathing.
//
// What the screens of waking the clone are made of: the picture that breathes and gets its colour back, the
// big cards, the box to write in, the bar at the bottom, and the keys (arrows, Return, Space, Esc).

import AppKit
import SwiftUI

extension Color {
    private static func pair(_ light: UInt32, _ dark: UInt32) -> Color {
        Color(nsColor: NSColor(name: nil) { a in
            let v = a.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua ? dark : light
            return NSColor(srgbRed: CGFloat((v >> 16) & 0xFF) / 255, green: CGFloat((v >> 8) & 0xFF) / 255, blue: CGFloat(v & 0xFF) / 255, alpha: 1)
        })
    }
    /// This page alone is plain white: nothing on it but him and one question.
    static let clonePage = pair(0xFFFFFF, 0x1C1C1E)
    static let cloneCard = pair(0xFFFFFF, 0x2C2C2E)
    static let clonePicked = pair(0xFFF8F0, 0x3A3A3C)
    static let cloneEdge = pair(0xE4E0D9, 0x48484B)
    static let cloneMark = pair(0xD3CDC3, 0x6A6A6E)
    static let cloneSoft = pair(0xF7F5F1, 0x2C2C2E)
    /// The quiet buttons and the small pills.
    static let cloneGray = pair(0xF4F2EE, 0x3A3A3C)
    /// The price list, the place to drop files.
    static let cloneTray = pair(0xFBFAF8, 0x2C2C2E)
    static let cloneTrayEdge = pair(0xECE8E0, 0x48484B)
    /// What could be written, in the box before anything is.
    static let cloneHint = pair(0xA9A49B, 0x8E8E93)
    static let cloneOk = pair(0x2E9E5B, 0x30D158)
    static let cloneOkDot = pair(0x34C759, 0x30D158)
    static let cloneOff = pair(0xE4E0D9, 0x48484B)
}

enum CloneStill {
    /// Tests and pictures: everything where it ends up, nothing moving.
    /// `CS_LIVE`: the test that looks at the real window has everything moving, as he has it.
    static let on = ProcessInfo.processInfo.environment["XCTestConfigurationFilePath"] != nil && ProcessInfo.processInfo.environment["CS_LIVE"] == nil
    /// Shown with a made-up state and nobody behind it: nothing is asked of the core.
    static let posed = ProcessInfo.processInfo.environment["CS_LIVE"] != nil
}

/// How these screens move: the same as the app's own (`Motion`) until set otherwise, and set without changing the rest of the app.
enum CloneMotion {
    static let move = Animation.smooth(duration: 0.3, extraBounce: 0)
    static let hover = Animation.easeOut(duration: 0.15)
}

// ------------------------------------------------------------------ the picture

/// How awake he looks: asleep he is grey, blurred, half there; then the colour comes back with each answer.
struct CloneLook: Equatable {
    var color: Double
    var asleep = false
}

/// My picture, else the first letter of my name on a warm round.
struct CloneFaceView: View {
    let owner: String
    let look: CloneLook
    var shadow = true
    /// How much of the room it is given the picture takes; the rest is for its shadow and its blur.
    var share: CGFloat = 1
    private var face: CloneFace { .shared }

    var body: some View {
        GeometryReader { g in
            let d = min(g.size.width, g.size.height) * share
            Group {
                if let i = face.trying ?? face.image {
                    Image(nsImage: i).resizable().interpolation(.high).scaledToFill()
                } else {
                    ZStack {
                        LinearGradient(colors: [Color(red: 1, green: 0.80, blue: 0.58), Color(red: 0.95, green: 0.54, blue: 0.14)], startPoint: .top, endPoint: .bottom)
                        Text(verbatim: String(owner.first.map(String.init) ?? "")).font(.system(size: d * 0.42, weight: .semibold)).foregroundStyle(Color.csDarkText)
                    }
                }
            }
            .frame(width: d, height: d).clipShape(Circle())
            .saturation(look.asleep ? 0 : max(0.08, look.color))
            .brightness(look.asleep || look.color >= 1 && !shadow ? 0 : 0.02)
            .blur(radius: look.asleep ? d * 0.027 : 0)
            .opacity(look.asleep ? 0.38 : 1)
            .shadow(color: .black.opacity(shadow ? 0.10 : 0), radius: 22, y: 18)
            .animation(Motion.reduce ? .easeOut(duration: 0.2) : .easeOut(duration: look.asleep ? 0.3 : 2.4), value: look)
            .position(x: g.size.width / 2, y: g.size.height / 2)
        }
        .accessibilityHidden(true)
    }
}

/// The same, breathing. The breath is Core Animation's: nothing is laid out again for it.
struct CloneAvatar: View {
    let owner: String
    let look: CloneLook
    let size: CGFloat
    var body: some View {
        Group {
            if CloneStill.on || Motion.reduce { CloneFaceView(owner: owner, look: look) } else { Breath(owner: owner, look: look) }
        }
        .frame(width: size, height: size)
    }
}

/// Not private: what the pictures do not show (`CloneStill`) is looked at by a test of its own.
struct Breath: NSViewRepresentable {
    let owner: String
    let look: CloneLook

    final class Host: NSView {
        var inner: NSHostingView<CloneFaceView>?
        /// Its shadow, breathing with it.
        private let glow = CALayer()
        private var made: CGSize = .zero
        override init(frame: NSRect) {
            super.init(frame: frame)
            wantsLayer = true
            layer?.masksToBounds = false
            glow.shadowColor = NSColor(srgbRed: 29 / 255, green: 28 / 255, blue: 26 / 255, alpha: 1).cgColor
            layer?.insertSublayer(glow, at: 0)
        }
        required init?(coder: NSCoder) { nil }
        override func hitTest(_ p: NSPoint) -> NSView? { nil }
        override func layout() {
            super.layout()
            // Room around it for its shadow and its blur; the picture itself keeps the size asked for (`share`).
            let room = bounds.width * Self.room
            inner?.frame = bounds.insetBy(dx: -room, dy: -room)
            CATransaction.begin()
            CATransaction.setDisableActions(true)
            glow.frame = bounds
            glow.shadowPath = CGPath(ellipseIn: bounds, transform: nil)
            CATransaction.commit()
            breathe()
        }
        override func viewDidMoveToWindow() {
            super.viewDidMoveToWindow()
            made = .zero
            breathe()
        }
        /// On each side, in parts of the picture's width.
        static let room: CGFloat = 0.5
        static var share: CGFloat { 1 / (1 + 2 * room) }

        private func breathe() {
            guard window != nil, bounds.width > 0, made != bounds.size else { return }
            made = bounds.size
            // AppKit moves a view's layer to its own anchor once the view is drawn: read after that, or it grows out of a corner.
            DispatchQueue.main.async { [weak self] in self?.start() }
        }
        private func start() {
            guard window != nil, let l = inner?.layer else { return }
            let x = CABasicAnimation(keyPath: "transform")
            x.fromValue = CATransform3DIdentity
            x.toValue = Self.grown(l)
            x.duration = 2.1
            x.autoreverses = true
            x.repeatCount = .infinity
            x.timingFunction = CAMediaTimingFunction(name: .easeInEaseOut)
            x.isRemovedOnCompletion = false
            l.add(x, forKey: "breath")
            for (key, from, to) in [("shadowOpacity", 0.10, 0.16), ("shadowRadius", 22, 30), ("shadowOffset.height", -18, -24)] as [(String, Double, Double)] {
                let a = CABasicAnimation(keyPath: key)
                a.fromValue = from
                a.toValue = to
                a.duration = x.duration
                a.autoreverses = true
                a.repeatCount = .infinity
                a.timingFunction = x.timingFunction
                a.isRemovedOnCompletion = false
                glow.add(a, forKey: key)
            }
        }
        func shade(_ asleep: Bool) { glow.opacity = asleep ? 0.38 : 1 }
        /// Grown about its middle, wherever the layer's own anchor is.
        static func grown(_ l: CALayer, _ s: CGFloat = 1.035) -> CATransform3D {
            let b = l.bounds.size, a = l.anchorPoint
            return CATransform3DScale(CATransform3DMakeTranslation((0.5 - a.x) * b.width * (1 - s), (0.5 - a.y) * b.height * (1 - s), 0), s, s, 1)
        }
    }

    func makeNSView(context: Context) -> Host {
        let h = Host()
        let v = NSHostingView(rootView: view)
        v.wantsLayer = true
        v.layer?.masksToBounds = false
        h.inner = v
        h.addSubview(v)
        h.shade(look.asleep)
        return h
    }
    func updateNSView(_ h: Host, context: Context) {
        h.inner?.rootView = view
        h.shade(look.asleep)
    }
    private var view: CloneFaceView { CloneFaceView(owner: owner, look: look, shadow: false, share: Host.share) }
}

// ------------------------------------------------------------------ words

/// Type as the drawings give it: its size, and how high a line of it is.
struct WakeLine: ViewModifier {
    let size: CGFloat
    let line: CGFloat
    var weight: Font.Weight = .regular
    var track: CGFloat = 0

    @MainActor private static var own: [CGFloat: CGFloat] = [:]
    @MainActor static func natural(_ size: CGFloat) -> CGFloat {
        if let h = own[size] { return h }
        let h = NSLayoutManager().defaultLineHeight(for: .systemFont(ofSize: size))
        own[size] = h
        return h
    }
    /// The system sets Chinese, Japanese and Korean about a twentieth tighter at the size of a title; drawn, a character is as
    /// wide as its size. What is missing is given back.
    @MainActor private static var wide: [CGFloat: CGFloat] = [:]
    @MainActor static func loose(_ size: CGFloat) -> CGFloat {
        guard ["zh", "ja", "ko"].contains(where: { (Bundle.main.preferredLocalizations.first ?? "").hasPrefix($0) }) else { return 0 }
        if let w = wide[size] { return w }
        let w = max(0, size - NSAttributedString(string: "永", attributes: [.font: NSFont.systemFont(ofSize: size)]).size().width)  // zh-ok: CJK glyph width
        wide[size] = w
        return w
    }
    func body(content: Content) -> some View {
        let more = line - Self.natural(size)
        content.font(.system(size: size, weight: weight)).tracking(track + Self.loose(size)).lineSpacing(max(0, more)).padding(.vertical, more / 2)
    }
}

extension View {
    func wake(_ size: CGFloat, _ line: CGFloat, _ weight: Font.Weight = .regular, track: CGFloat = 0) -> some View { modifier(WakeLine(size: size, line: line, weight: weight, track: track)) }
}

// ------------------------------------------------------------------ layout

/// Cards in rows, each row in the middle: as many in a row as fit at no less than `least` wide; those of a row
/// as tall as its tallest.
struct CloneGrid: Layout {
    let width: CGFloat
    let least: CGFloat
    var gap: CGFloat = 16
    var most: Int = 4

    static func columns(_ whole: CGFloat, count: Int, width: CGFloat, least: CGFloat, gap: CGFloat, most: Int) -> Int {
        guard count > 0 else { return 1 }
        var n = min(count, most)
        while n > 1, CGFloat(n) * least + CGFloat(n - 1) * gap > whole { n -= 1 }
        // Four that do not go in one row go two and two, not three and one.
        if count == 4, n == 3 { n = 2 }
        return n
    }

    private func plan(_ whole: CGFloat, _ s: Subviews) -> (n: Int, w: CGFloat, rows: [CGFloat]) {
        let n = Self.columns(whole, count: s.count, width: width, least: least, gap: gap, most: most)
        let w = min(width, (whole - CGFloat(n - 1) * gap) / CGFloat(n))
        var rows: [CGFloat] = []
        for i in stride(from: 0, to: s.count, by: n) {
            rows.append(s[i..<min(i + n, s.count)].map { $0.sizeThatFits(ProposedViewSize(width: w, height: nil)).height }.max() ?? 0)
        }
        return (n, w, rows)
    }

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let whole = proposal.width.map { $0.isFinite ? $0 : 880 } ?? 880
        let p = plan(whole, subviews)
        return CGSize(width: whole, height: p.rows.reduce(0, +) + gap * CGFloat(max(0, p.rows.count - 1)))
    }

    func placeSubviews(in b: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        let p = plan(b.width, subviews)
        var y = b.minY
        for (r, h) in p.rows.enumerated() {
            let ids = Array(stride(from: r * p.n, to: min((r + 1) * p.n, subviews.count), by: 1))
            let row = CGFloat(ids.count) * p.w + CGFloat(ids.count - 1) * gap
            var x = b.midX - row / 2
            for i in ids {
                subviews[i].place(at: CGPoint(x: x, y: y), proposal: ProposedViewSize(width: p.w, height: h))
                x += p.w + gap
            }
            y += h + gap
        }
    }
}

/// Words as wide as they are, row after row, each row in the middle.
struct CloneFlowRows: Layout {
    var gap: CGFloat = 12

    private func rows(_ whole: CGFloat, _ s: Subviews) -> [(ids: [Int], width: CGFloat, height: CGFloat)] {
        var out: [(ids: [Int], width: CGFloat, height: CGFloat)] = []
        for (i, v) in s.enumerated() {
            let d = v.sizeThatFits(ProposedViewSize(width: whole, height: nil)), w = min(d.width, whole)
            if let l = out.last, l.width + gap + w <= whole {
                out[out.count - 1] = (l.ids + [i], l.width + gap + w, max(l.height, d.height))
            } else { out.append(([i], w, d.height)) }
        }
        return out
    }

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let whole = proposal.width.map { $0.isFinite ? $0 : 860 } ?? 860
        let r = rows(whole, subviews)
        return CGSize(width: whole, height: r.map(\.height).reduce(0, +) + gap * CGFloat(max(0, r.count - 1)))
    }

    func placeSubviews(in b: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        var y = b.minY
        for r in rows(b.width, subviews) {
            var x = b.midX - r.width / 2
            for i in r.ids {
                let d = subviews[i].sizeThatFits(ProposedViewSize(width: b.width, height: nil)), w = min(d.width, b.width)
                subviews[i].place(at: CGPoint(x: x, y: y), proposal: ProposedViewSize(width: w, height: r.height))
                x += w + gap
            }
            y += r.height + gap
        }
    }
}

// ------------------------------------------------------------------ cards and marks

/// A round to pick one, a square to pick several; orange with a tick when picked.
struct CloneMark: View {
    let on: Bool
    var square = false
    var size: CGFloat = 22
    var body: some View {
        ZStack {
            if square {
                RoundedRectangle(cornerRadius: 6, style: .continuous).fill(on ? Color.csOrange : .clear)
                RoundedRectangle(cornerRadius: 6, style: .continuous).strokeBorder(on ? Color.clear : Color.cloneMark, lineWidth: 1.5)
            } else {
                Circle().fill(on ? Color.csOrange : .clear)
                Circle().strokeBorder(on ? Color.clear : Color.cloneMark, lineWidth: 1.5)
            }
            if on { Image(systemName: "checkmark").font(.system(size: size * 0.5, weight: .bold)).foregroundStyle(Color.csDarkText) }
        }
        .frame(width: size, height: size)
        .accessibilityHidden(true)
    }
}

/// The white block a card is, orange-edged when picked, a dark ring when the keys are on it.
struct CloneBlock: ViewModifier {
    let on: Bool
    var keyed = false
    var radius: CGFloat = 20
    @State private var hover = false
    @Environment(\.isEnabled) private var enabled
    static let ink = Color(red: 29 / 255, green: 28 / 255, blue: 26 / 255)

    func body(content: Content) -> some View {
        // Rounded all the way at the ends (the words to tick) is a plain arc, not the softened corner.
        let shape = RoundedRectangle(cornerRadius: radius, style: radius == 25 ? .circular : .continuous)
        content
            .background {
                if on {
                    shape.fill(Color.clonePicked).shadow(color: Color.csOrange.opacity(0.12), radius: 15, y: 10)
                } else {
                    shape.fill(Color.cloneCard).shadow(color: Self.ink.opacity(0.04), radius: 1, y: 1).shadow(color: Self.ink.opacity(0.06), radius: 15, y: 10)
                }
            }
            .overlay(shape.fill(Color.black.opacity(hover && enabled ? 0.02 : 0)).allowsHitTesting(false))
            .overlay(shape.strokeBorder(on ? Color.csOrange : Color.csText.opacity(0.10), lineWidth: on ? 2 : 0.5).allowsHitTesting(false))
            .overlay(RoundedRectangle(cornerRadius: radius + 4, style: radius == 25 ? .circular : .continuous).strokeBorder(Color.csText.opacity(keyed ? 0.55 : 0), lineWidth: 2).padding(-4).allowsHitTesting(false))
            .contentShape(shape)
            .onHover { hover = $0 }
            .animation(CloneMotion.hover, value: hover)
            .animation(CloneMotion.hover, value: on)
    }
}

/// How big a question's cards are, and how their words sit.
enum CloneCardSize: Equatable {
    /// Two big ones, the words in the middle.
    case big
    /// Only a word: man, woman.
    case word
    /// Four in a row.
    case small
    /// A name and what it means, from the left; this wide.
    case line(CGFloat)
    /// A sentence to say.
    case said

    var width: CGFloat {
        switch self {
        case .big: 300
        case .word: 220
        case .small: 190
        case .line(let w): w
        case .said: 270
        }
    }
    var least: CGFloat {
        switch self {
        case .big: 210
        case .word, .said: 200
        case .small: 150
        case .line: 190
        }
    }
    var height: CGFloat {
        switch self {
        case .big: 170
        case .word, .said: 120
        case .small: 100
        case .line: 118
        }
    }
    var gap: CGFloat {
        switch self {
        case .big: 20
        case .line(270): 14
        default: 16
        }
    }
    var corner: CGFloat {
        switch self {
        case .big: 24
        case .word, .small: 22
        case .line, .said: 20
        }
    }
    /// From the words above to the cards.
    var top: CGFloat {
        switch self {
        case .big, .said: 34
        default: 30
        }
    }
}

struct CloneCard: View {
    let option: CloneOption
    let size: CloneCardSize
    let on: Bool
    var square = false
    var keyed = false
    /// About how many characters go in a line of the narrower ones.
    var line = 11
    let tap: () -> Void

    var body: some View {
        Button(action: tap) { words.contentShape(Rectangle()) }
            .buttonStyle(.plain)
            .modifier(CloneBlock(on: on, keyed: keyed, radius: size.corner))
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(option.sub.isEmpty ? option.title : option.title + ", " + option.sub)
            .accessibilityAddTraits(on ? [.isButton, .isSelected] : .isButton)
            .accessibilityAction(.default, tap)
    }

    private var mark: some View { CloneMark(on: on, square: square).padding(16) }

    @ViewBuilder private var words: some View {
        switch size {
        case .big, .word, .small:
            let title: CGFloat = size == .small ? 19 : option.title.count > 14 ? 20 : 26
            VStack(spacing: 8) {
                Text(size == .big ? CloneWords.balanced(option.title, line: title > 20 ? 9 : 12) : Fmt.noOrphan(option.title)).wake(title, size == .small ? 26 : title + 8, .semibold, track: -0.3)
                if !option.sub.isEmpty { Text(Fmt.noOrphan(option.sub)).wake(15, 22).foregroundStyle(Color.csFaint) }
            }
            .multilineTextAlignment(.center).fixedSize(horizontal: false, vertical: true)
            .padding(.horizontal, size == .small ? 12 : 28).padding(.vertical, size == .big ? 28 : 16)
            .frame(maxWidth: .infinity, minHeight: size.height, maxHeight: .infinity)
            .overlay(alignment: .bottomTrailing) { mark }
        case .line, .said:
            VStack(alignment: .leading, spacing: 8) {
                if size == .said { Text(CloneWords.balanced(option.title, line: line)).wake(18, 27, .semibold) } else { Text(CloneWords.balanced(option.title, line: line)).wake(19, 26, .semibold, track: -0.2) }
                if !option.sub.isEmpty { Text(Fmt.noOrphan(option.sub)).wake(15, 22).foregroundStyle(Color.csFaint) }
            }
            .fixedSize(horizontal: false, vertical: true)
            .padding(22).padding(.trailing, option.sub.count > 12 ? 14 : 0)
            .frame(maxWidth: .infinity, minHeight: size.height, maxHeight: .infinity, alignment: .topLeading)
            .overlay(alignment: .bottomTrailing) { mark }
        }
    }
}

/// One way of talking: which it is in small type, under it how it would sound.
struct CloneToneCard: View {
    let option: CloneOption
    let on: Bool
    var keyed = false
    let tap: () -> Void

    private var says: String {
        let s = option.sub.isEmpty ? option.title : option.sub
        return s.hasPrefix(L("clone.openQuote")) ? s : L("clone.quoted %@", s)
    }

    var body: some View {
        Button(action: tap) {
            VStack(alignment: .leading, spacing: 8) {
                Text(option.sub.isEmpty ? " " : option.title).wake(14, 18).foregroundStyle(Color.csFaint).padding(.trailing, 30)
                Text(CloneWords.balanced(says, line: 13)).wake(17, 25, .semibold)
            }
            .fixedSize(horizontal: false, vertical: true)
            .padding(.horizontal, 20).padding(.vertical, 18)
            .frame(maxWidth: .infinity, minHeight: 112, maxHeight: .infinity, alignment: .topLeading)
            .overlay(alignment: .topTrailing) { CloneMark(on: on).padding(.top, 15).padding(.trailing, 16) }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .modifier(CloneBlock(on: on, keyed: keyed))
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(option.title + ", " + says)
        .accessibilityAddTraits(on ? [.isButton, .isSelected] : .isButton)
        .accessibilityAction(.default, tap)
    }
}

/// A word to tick: hobbies, who comes.
struct CloneChip: View {
    let option: CloneOption
    let on: Bool
    var keyed = false
    var mark: CGFloat = 20
    let tap: () -> Void
    var body: some View {
        Button(action: tap) {
            HStack(spacing: 10) {
                CloneMark(on: on, square: true, size: mark)
                Text(option.title).font(.system(size: 17, weight: .semibold)).fixedSize(horizontal: false, vertical: true)
            }
            .padding(.leading, 16).padding(.trailing, 22).padding(.vertical, 10).frame(minHeight: 50)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .modifier(CloneBlock(on: on, keyed: keyed, radius: 25))
        .accessibilityLabel(option.title)
        .accessibilityAddTraits(on ? .isSelected : [])
    }
}

/// A small pill that does something at once: the reasons, other ways to say it, other addresses.
struct ClonePill: View {
    let text: String
    var keyed = false
    var height: CGFloat = 38
    var pad: CGFloat = 16
    let tap: () -> Void
    @State private var hover = false
    var body: some View {
        Button(action: tap) {
            Text(text).font(.system(size: 15)).fixedSize(horizontal: false, vertical: true).multilineTextAlignment(.leading)
                .padding(.horizontal, pad).padding(.vertical, 8).frame(minHeight: height)
                .background(RoundedRectangle(cornerRadius: height / 2, style: .circular).fill(hover ? Color.csChip : Color.cloneGray))
                .overlay(RoundedRectangle(cornerRadius: 22, style: .continuous).strokeBorder(Color.csText.opacity(keyed ? 0.55 : 0), lineWidth: 2).padding(-3))
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain).onHover { hover = $0 }
        .animation(CloneMotion.hover, value: hover)
    }
}

/// A line of grey words that is a button: Back, Skip this question, Another batch.
struct CloneLink: View {
    let title: String
    var keyed = false
    let tap: () -> Void
    @State private var hover = false
    var body: some View {
        Button(action: tap) {
            Text(title).font(.system(size: 16)).foregroundStyle(hover ? Color.csText : Color.csFaint)
                .fixedSize(horizontal: false, vertical: true).multilineTextAlignment(.center)
                .padding(.vertical, 8).padding(.horizontal, 10)
                .overlay(RoundedRectangle(cornerRadius: 10, style: .continuous).strokeBorder(Color.csText.opacity(keyed ? 0.55 : 0), lineWidth: 2))
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain).onHover { hover = $0 }
        .animation(CloneMotion.hover, value: hover)
    }
}

/// The buttons of these screens, as drawn: round at the ends, the one to press in orange from light to deep, the other one quiet.
struct CloneCapsule: ButtonStyle {
    enum Kind { case orange, gray }
    var kind: Kind = .orange
    var height: CGFloat = 48
    var font: CGFloat = 17
    var pad: CGFloat = 30
    var least: CGFloat = 0
    /// As wide as it is given, not as its words.
    var fills = false

    func makeBody(configuration: Configuration) -> some View { Look(c: configuration, s: self) }

    private struct Look: View {
        let c: ButtonStyleConfiguration
        let s: CloneCapsule
        @State private var hover = false
        @Environment(\.isEnabled) private var enabled
        var body: some View {
            let orange = s.kind == .orange && enabled
            c.label.font(.system(size: s.font, weight: .semibold)).foregroundStyle(orange ? Color.csDarkText : enabled ? Color.csText : Color.csFaint)
                .lineLimit(1).minimumScaleFactor(s.fills ? 0.7 : 1).fixedSize(horizontal: !s.fills, vertical: true)
                .padding(.horizontal, s.pad).frame(minWidth: s.least, minHeight: s.height, maxHeight: s.height)
                .background {
                    if orange {
                        Capsule(style: .circular).fill(LinearGradient(colors: [Color(red: 1, green: 138 / 255, blue: 31 / 255), Color(red: 242 / 255, green: 106 / 255, blue: 0)], startPoint: .top, endPoint: .bottom))
                    } else {
                        Capsule(style: .circular).fill(Color.cloneGray)
                    }
                }
                .overlay(Capsule(style: .circular).fill(Color.black.opacity(!enabled ? 0 : c.isPressed ? 0.1 : hover ? 0.04 : 0)).allowsHitTesting(false))
                .contentShape(Capsule())
                .onHover { hover = $0 }
                .animation(CloneMotion.hover, value: hover)
                .animation(CloneMotion.hover, value: enabled)
        }
    }
}

struct CloneButton: View {
    let title: String
    var kind: CloneCapsule.Kind = .orange
    var off = false
    /// The one button of the first two screens, wider.
    var wide = false
    let tap: () -> Void
    var body: some View {
        Button(title, action: tap).buttonStyle(CloneCapsule(kind: kind, pad: wide ? 40 : 30, least: wide ? 150 : 0)).disabled(off)
    }
}

/// A grey box with a tick in it: “If others ask, don't say…”.
struct CloneTickBox: View {
    let title: String
    let note: String
    @Binding var on: Bool
    var keyed = false
    var body: some View {
        Button { on.toggle() } label: {
            HStack(spacing: 12) {
                CloneMark(on: on, square: true)
                VStack(alignment: .leading, spacing: 2) {
                    Text(title).wake(16, 22, .semibold)
                    Text(note).wake(14, 20).foregroundStyle(Color.csFaint)
                }
                .fixedSize(horizontal: false, vertical: true)
            }
            .padding(.horizontal, 20).padding(.vertical, 14)
            .background(RoundedRectangle(cornerRadius: 16, style: .continuous).fill(Color.cloneSoft))
            .overlay(RoundedRectangle(cornerRadius: 19, style: .continuous).strokeBorder(Color.csText.opacity(keyed ? 0.55 : 0), lineWidth: 2).padding(-3))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(title + ", " + note)
        .accessibilityValue(L(on ? "set.on" : "set.off"))
        .accessibilityAddTraits(.isToggle)
        .accessibilityAction(.default) { on.toggle() }
    }
}

// ------------------------------------------------------------------ writing

/// A box to write in: it grows with the words and the page scrolls, never the box. Return hands it over where
/// `send` is given (⇧Return: a new line); without it Return is a new line (a price list pasted in).
struct CloneWrite: View {
    @Binding var text: String
    let label: String
    var hint = ""
    var least: CGFloat = 146
    var font: CGFloat = 18
    var focused: FocusState<Bool>.Binding
    var send: (() -> Void)?
    var escape: () -> Void = {}

    var body: some View {
        ZStack(alignment: .topLeading) {
            if text.isEmpty, !hint.isEmpty {
                Text(hint).font(.system(size: font)).lineSpacing(font * 0.5).foregroundStyle(Color.cloneHint)
                    .padding(.leading, 5).fixedSize(horizontal: false, vertical: true).allowsHitTesting(false).accessibilityHidden(true)
            }
            TextEditor(text: $text)
                .font(.system(size: font)).lineSpacing(font * 0.5).scrollContentBackground(.hidden).scrollDisabled(true)
                .frame(minHeight: least, alignment: .top).fixedSize(horizontal: false, vertical: true)
                .focused(focused)
                .accessibilityLabel(label)
                .onKeyPress(.return, phases: .down) { p in
                    guard let send, ReturnKey.sends(p) else { return .ignored }
                    send()
                    return .handled
                }
                .onKeyPress(.escape) { escape(); return .handled }
        }
        .padding(.horizontal, 19).padding(.vertical, 24)
        .background(RoundedRectangle(cornerRadius: 22, style: .continuous).fill(Color.cloneCard).shadow(color: CloneBlock.ink.opacity(0.05), radius: 15, y: 10))
        .overlay(RoundedRectangle(cornerRadius: 22, style: .continuous).strokeBorder(Color.csText.opacity(0.12), lineWidth: 1).allowsHitTesting(false))
        .contentShape(Rectangle())
        .onTapGesture { focused.wrappedValue = true }
    }
}

// ------------------------------------------------------------------ the keys

/// The arrows go over what can be tapped (the first `cards` in rows of `columns`, then the rest one by one), Return
/// and Space press it; with nothing under them Return is the screen's own button. Esc is `escape`.
@MainActor
struct CloneKeys {
    /// The screen these are of: one on its way out does not take them back.
    let here: String
    @Binding var at: Int?
    let cards: Int
    let columns: Int
    /// What Return and Space do on each, in order.
    let press: [() -> Void]
    /// Several can be ticked: Space ticks, Return goes on.
    var many = false
    let go: () -> Void
    let escape: () -> Void
    var writing = false

    func take(_ k: KeyEquivalent) -> Bool {
        switch k {
        case .rightArrow: at = Self.move(at, .right, cards, columns, press.count)
        case .leftArrow: at = Self.move(at, .left, cards, columns, press.count)
        case .downArrow: at = Self.move(at, .down, cards, columns, press.count)
        case .upArrow: at = Self.move(at, .up, cards, columns, press.count)
        case .space:
            guard let i = at, press.indices.contains(i) else { return false }
            press[i]()
        case .return:
            if let i = at, press.indices.contains(i), !(many && i < cards) { press[i]() } else { go() }
        case .escape: escape()
        default: return false
        }
        return true
    }

    enum Way { case left, right, up, down }

    nonisolated static func move(_ at: Int?, _ way: Way, _ cards: Int, _ columns: Int, _ all: Int) -> Int? {
        guard all > 0 else { return nil }
        guard let i = at else { return 0 }
        switch way {
        case .right: return min(all - 1, i + 1)
        case .left: return max(0, i - 1)
        case .down:
            if i >= cards { return min(all - 1, i + 1) }
            if i + columns < cards { return i + columns }
            // A short last row: its last one; under the last row, what follows the cards.
            if i / columns < (cards - 1) / columns { return cards - 1 }
            return cards < all ? cards : i
        case .up:
            if i > cards || (i == cards && cards == 0) { return max(0, i - 1) }
            if i == cards { return cards - 1 }
            return i - columns >= 0 ? i - columns : i
        }
    }
}

/// The page takes the keys in one place that stays, whatever screen comes and goes; each screen says what they do on it.
@MainActor
@Observable
final class CloneKeyboard {
    /// By screen: the next one may be drawn before the page knows it is there.
    @ObservationIgnored private var all: [String: CloneKeys] = [:]
    /// Bumped when nothing is being written any more: the page has the keys again.
    private(set) var back = 0

    func set(_ k: CloneKeys) { all[k.here] = k }
    func of(_ here: String) -> CloneKeys? { all[here] }
    func only(_ here: String) { all = all.filter { $0.key == here } }
    func done() { back += 1 }

    /// A screen whose box is written in at once takes the cursor after the page took the keys; false when it went meanwhile.
    static func settled() async -> Bool { (try? await Task.sleep(for: .milliseconds(80))) != nil }
}

extension EnvironmentValues {
    @Entry var cloneKeyboard: CloneKeyboard?
    /// How short of room a question is (CloneSetupPage.settle): 0 as drawn, 1 everything closer together, 2 what is under the cards goes
    /// into the bar.
    @Entry var cloneTight = 0
}

private struct CloneKeysOn: ViewModifier {
    let keys: CloneKeys
    let writing: Bool
    @Environment(\.cloneKeyboard) private var board
    func body(content: Content) -> some View {
        board?.set(keys)
        return content.onChange(of: writing) { _, w in if !w { board?.done() } }
    }
}

/// On the page itself.
struct CloneKeysHere: ViewModifier {
    let board: CloneKeyboard
    let here: String
    @FocusState private var on: Bool
    func body(content: Content) -> some View {
        content
            .environment(\.cloneKeyboard, board)
            .focusable().focusEffectDisabled().focused($on)
            .onAppear { on = true }
            .onChange(of: here) { _, h in
                take()
                board.only(h)
            }
            .onChange(of: board.back) { _, _ in take() }
            .onKeyPress(phases: .down) { p in
                // While something is written the keys are its box's (the page is asked first, it being around the box).
                guard p.modifiers.isDisjoint(with: [.command, .option, .control, .shift]), let k = board.of(here), !k.writing else { return .ignored }
                return k.take(p.key) ? .handled : .ignored
            }
    }

    /// Asked for anew: what had the keys may have gone with its screen, and this still says it has them.
    private func take() {
        on = false
        DispatchQueue.main.async { on = true }
    }
}

extension View {
    func cloneKeys(_ k: CloneKeys, writing: Bool = false) -> some View {
        var k = k
        k.writing = writing
        return modifier(CloneKeysOn(keys: k, writing: writing))
    }
}
