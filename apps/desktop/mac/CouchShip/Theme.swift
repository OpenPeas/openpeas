// The desktop look: warm white, flat white cards, buttons without borders that go from
// solid orange to the faintest, near-black text; dark mode uses the macOS
// system greys, never orange laid over black.

import AppKit
import SwiftUI

extension Color {
    private static func dyn(_ light: UInt32, _ dark: UInt32) -> Color {
        Color(nsColor: NSColor(name: nil) { a in
            let v = a.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua ? dark : light
            return NSColor(srgbRed: CGFloat((v >> 16) & 0xFF) / 255, green: CGFloat((v >> 8) & 0xFF) / 255,
                           blue: CGFloat(v & 0xFF) / 255, alpha: 1)
        })
    }
    static let csPage = dyn(0xF6F3EE, 0x1C1C1E)
    static let csWindow = dyn(0xFAF8F3, 0x1C1C1E)
    static let csCard = dyn(0xFFFFFF, 0x2C2C2E)
    static let csInset = dyn(0xF4F1EB, 0x3A3A3C)
    static let csChip = dyn(0xECE7DF, 0x3A3A3C)
    static let csText = dyn(0x1D1C1A, 0xF5F5F7)
    static let csSecondary = dyn(0x6E6B65, 0xA1A1A6)
    static let csFaint = dyn(0x8A857C, 0x8E8E93)
    static let csLine = dyn(0xF0ECE5, 0x3A3A3C)
    static let csGray = dyn(0xF0ECE5, 0x3A3A3C)
    static let csOrange = Color(red: 0xF2 / 255, green: 0x8A / 255, blue: 0x24 / 255)
    static let csOrangeText = dyn(0xB4530C, 0xFF9F45)
    static let csGreen = dyn(0x28C840, 0x30D158)
    /// The words of an AI at work ("Working on it""3/5""Running a command"): the bright
    /// green is too pale for type on white (2.3:1), this one is 5.4:1 there and 6.9:1 on dark cards.
    static let csRunText = dyn(0x1D7A2E, 0x30D158)
    static let csYellow = dyn(0xFEBC2E, 0xFFD60A)
    static let csRed = dyn(0xFF5F57, 0xFF6961)
    static let csRedText = dyn(0xC4321F, 0xFF6961)
    static let csDotGray = dyn(0xB9B3A8, 0x8E8E93)
    static let csIconBg = dyn(0xFFF1D2, 0x3A3A3C)
    static let csIconFg = dyn(0xB4530C, 0xFF9F45)
    static let csOkBg = dyn(0xE3F6E6, 0x3A3A3C)
    static let csOkFg = dyn(0x1D7A2E, 0x30D158)
    static let csRingTrack = dyn(0xEEEAE2, 0x3A3A3C)
    /// The same on a grey card.
    static let csRingTrackOn = dyn(0xDED8CD, 0x56565A)
    static let csAddBg = dyn(0xE6F6E9, 0x1F3A26)
    static let csDelBg = dyn(0xFCE8E6, 0x3E2524)
    static let csDangerBg = dyn(0xFCE8E6, 0x3E2524)
    static let csDangerText = dyn(0xB42318, 0xFF6961)
    /// Where one is in the app (the rail, the terminals' tabs, a project picked), words found.
    static let csSelected = dyn(0xFCE2C8, 0x4C4C50)
    /// A task's card that is picked or shown in the terminals: orange is
    /// left to the one button to press.
    static let csPicked = dyn(0xE9E5DE, 0x3F3F42)
    /// The second and third of the three kinds of buttons on cards (the first is csOrange), the phone's
    /// `ui/buttons.tsx`: the other answers and the small ones on rows; Later, Explain, Decline, Stop it, one's own words.
    /// In the dark both are grey, the second with orange words: orange made dark turns brown.
    static let csSoft = dyn(0xFDC99F, 0x58585C)
    /// Light orange ground of a suggestion that has just come in after "Not now" (same as the phone, rgba(253,230,204); one step darker orange in dark mode)
    static let csFresh = dyn(0xFDE6CC, 0x5A3A1C)
    static let csSoftText = dyn(0x1D1C1A, 0xFFB870)
    static let csMild = dyn(0xFBECDD, 0x454548)
    /// The same on a grey card (a task's last one), where that is hardly there.
    static let csMildOn = dyn(0xF8E1CA, 0x505054)
    /// Nothing to press yet, on a grey card.
    static let csOffOn = dyn(0xEAE5DC, 0x444447)
    /// What one said oneself.
    static let csMine = dyn(0xFFE9D2, 0x48484B)
    /// What a command does to things (the small label): changes this Mac's files, reaches out or deletes.
    static let csBlueBg = dyn(0xE6EDFA, 0x2E3A50)
    static let csBlueText = dyn(0x2552A3, 0x8AB8FF)
    /// The blue dot at the top right of a task card: Unread (the official sidebar's blue dot)
    static let csBlue = dyn(0x2F7BF6, 0x5AA2FF)
    // Contacts: a picture without a photo, light blue with dark blue;
    // green is the clone across these pages (its words' bubbles, the tier pill, the card to wake it).
    static let csFaceBg = dyn(0xE6EDFA, 0x3A3A3C)
    static let csFaceFg = dyn(0x2552A3, 0x64A0FF)
    static let csCloneGreen = Color(red: 0x0E / 255, green: 0x7A / 255, blue: 0x43 / 255)
    static let csCloneBubble = dyn(0xDBEFDF, 0x1F3B28)
    static let csClonePill = dyn(0xE3F6E6, 0x21402A)
    static let csClonePillText = dyn(0x0E7A43, 0x30D158)
    /// Password-like content in a matter handed to me: the whole block light red.
    static let csSecretBg = dyn(0xFCE8E6, 0x3E2524)
    /// The grey dot at the top right of a task card: Working (the same colour as on the phone). One step darker than csDotGray: still visible on a white card while it fades in and out
    static let csDotRun = dyn(0x9A968F, 0x8E8E93)
    static let csRiskBg = dyn(0xFDE7E3, 0x4A2F2D)
    static let csReadBg = dyn(0xE3F6E6, 0x21402A)
    static let csLookBg = dyn(0xFFF1D2, 0x525256)
    /// Words to read, under a title: dark enough to read at a glance.
    static let csBody = dyn(0x45413B, 0xD1D1D6)
    /// A command as a terminal shows it: a dark block in
    /// both looks, darker than a card in the dark one with a thin edge so it stands apart; light type, its parts coloured.
    static let csTermBg = dyn(0x1F2023, 0x131315)
    static let csTermEdge = dyn(0x1F2023, 0x48484C)
    static let csTermText = dyn(0xE6E6E9, 0xE6E6E9)
    static let csTermPrompt = dyn(0x8B929C, 0x8B929C)
    static let csTermProgram = dyn(0x7EE787, 0x7EE787)
    static let csTermFlag = dyn(0x79C0FF, 0x79C0FF)
    static let csTermString = dyn(0xF2CC60, 0xF2CC60)
    static let csTermOp = dyn(0xFF7B72, 0xFF7B72)
    static let csTermPath = dyn(0xD2A8FF, 0xD2A8FF)
    static let csDarkText = Color(red: 0x1D / 255, green: 0x1C / 255, blue: 0x1A / 255)
}

extension EnvironmentValues {
    /// The layout sweep (LayoutSweepTests) sets this to measure each piece of text that VoiceOver
    /// otherwise reads as one group.
    @Entry var a11ySplit = false
    /// Set on the mini window: parts it shares with the main window draw their big type a size
    /// smaller there (the mini window's large text goes smaller still; the main window stays as it is).
    @Entry var miniType = false
    /// On a grey card: what is set in it is white, the faintest buttons a shade deeper.
    @Entry var onInset = false
}

/// Pieces VoiceOver reads as one (a ring and its lines, a card's head); split for the layout sweep.
struct CombinedA11y: ViewModifier {
    @Environment(\.a11ySplit) private var split
    func body(content: Content) -> some View {
        content.accessibilityElement(children: split ? .contain : .combine)
    }
}

extension View {
    func combinedA11y() -> some View { modifier(CombinedA11y()) }
}

/// A localized string with `%@` / `%lld` arguments, from Localizable.strings.
/// One language's strings instead of the system's: Xcode's live previews (Previews.swift) show
/// Simplified Chinese on a Mac set to English. Nil in the app.
nonisolated(unsafe) var previewStrings: Bundle?

func L(_ key: String, _ args: CVarArg...) -> String {
    let f = (previewStrings ?? Bundle.main).localizedString(forKey: key, value: nil, table: nil)
    return args.isEmpty ? f : oneStop(String(format: f, locale: Locale.current, arguments: args))
}

/// "a las 7:20 p.m.""le 28 nov." at the end of a sentence: their own dot is the sentence's too.
func oneStop(_ s: String) -> String {
    guard s.contains("..") else { return s }
    return s.replacingOccurrences(of: "((?:[ap]\\.\\s?m|janv|févr|avr|juil|sept|oct|nov|déc)\\.)\\.(?=\\s|$)", with: "$1", options: .regularExpression)
}

/// `L` against one language's bundle (tests). Counts pick their singular or plural form from
/// Localizable.stringsdict, which build.py writes from strings/plurals.py.
func Lin(_ bundle: Bundle, _ locale: String, _ key: String, _ args: CVarArg...) -> String {
    let f = bundle.localizedString(forKey: key, value: nil, table: nil)
    return args.isEmpty ? f : String(format: f, locale: Locale(identifier: locale), arguments: args)
}

struct Dot: View {
    let c: StatusDot
    var size: CGFloat = 8
    var body: some View {
        Circle().fill(color).frame(width: size, height: size).accessibilityHidden(true)
    }
    var color: Color {
        switch c {
        case .green: .csGreen
        case .yellow: .csYellow
        case .red: .csRed
        case .gray: .csDotGray
        }
    }
}

/// A task's status dot, right in front of the status line and in the same colour as its text ("● Working");
/// it used to sit at the top right of the card beside the time, far from the text and in a different colour, which users did not understand.
/// While running it pulses gently; when unresponsive for a long time or the computer has not answered it stays still; `off` draws nothing. `tint`: the text's colour (given by `StatusLed`), the old colour when not given.
/// The pulsing is left to Core Animation (as WheelLayer); it stays still in tests, rendering, and with "Reduce motion".
struct TaskDotView: View {
    let dot: TaskDot
    var tint: Color? = nil
    static let size: CGFloat = 8
    var body: some View {
        Group {
            switch dot {
            case .off: Color.clear
            case .run where !WheelLayer.still: PulseLayer(color: tint ?? Self.color(dot))
            default: Circle().fill(tint ?? Self.color(dot))
            }
        }
        .frame(width: Self.size, height: Self.size)
        .accessibilityHidden(true)
    }

    static func color(_ d: TaskDot) -> Color {
        switch d {
        case .need: .csYellow
        case .run, .still: .csDotRun
        case .fresh: .csBlue
        case .fail: .csRedText
        case .off: .clear
        }
    }
}

/// The grey dot pulses: opacity 1 -> 0.35 and back, 1.2 s each; every dot follows the same clock, so those in a list light up and dim together.
private struct PulseLayer: NSViewRepresentable {
    var color: Color

    final class Host: NSView {
        let dot = CALayer()
        var color = NSColor(Color.csDotRun) { didSet { paint() } }
        static let half: CFTimeInterval = 1.2
        override init(frame: NSRect) {
            super.init(frame: frame)
            wantsLayer = true
            layer?.addSublayer(dot)
            paint()
        }
        required init?(coder: NSCoder) { nil }
        /// The colour as this light or dark look draws it.
        private func paint() {
            effectiveAppearance.performAsCurrentDrawingAppearance { dot.backgroundColor = color.cgColor }
        }
        override func viewDidChangeEffectiveAppearance() {
            super.viewDidChangeEffectiveAppearance()
            paint()
        }
        override func layout() {
            super.layout()
            dot.frame = bounds
            dot.cornerRadius = min(bounds.width, bounds.height) / 2
            pulse()
        }
        override func viewDidMoveToWindow() {
            super.viewDidMoveToWindow()
            pulse()
        }
        private func pulse() {
            guard window != nil, !Motion.reduce, dot.animation(forKey: "pulse") == nil else { return }
            let a = CABasicAnimation(keyPath: "opacity")
            a.fromValue = 1
            a.toValue = 0.35
            a.duration = Self.half
            a.autoreverses = true
            a.repeatCount = .infinity
            a.timingFunction = CAMediaTimingFunction(name: .easeInEaseOut)
            a.isRemovedOnCompletion = false
            // Counted from the same clock: dots that appear one after another keep the same pace
            let now = CACurrentMediaTime()
            a.beginTime = dot.convertTime(now, from: nil) - now.truncatingRemainder(dividingBy: Self.half * 2)
            dot.add(a, forKey: "pulse")
        }
    }

    func makeNSView(context: Context) -> Host {
        let h = Host()
        h.color = NSColor(color)
        return h
    }
    func updateNSView(_ v: Host, context: Context) {}
}

enum PillKind {
    /// On cards, from what is most likely pressed to the least: `primary`, one on a page;
    /// `soft`; `mild`. `gray` is for settings, connecting a phone and the boxes that ask.
    case primary, soft, mild, gray, white, danger, disabled
    /// Done: a green tick where the button was (Merge).
    case ok

    /// `onInset`: on a grey card.
    func bg(onInset: Bool = false) -> Color {
        switch self {
        case .primary: .csOrange
        case .disabled where onInset: .csOffOn
        case .gray, .disabled: .csGray
        case .white: .csCard
        case .soft: .csSoft
        case .mild: onInset ? .csMildOn : .csMild
        case .danger: .csDangerBg
        case .ok: .csOkBg
        }
    }

    var weight: Font.Weight {
        switch self {
        case .gray, .soft, .mild: .semibold
        default: .bold
        }
    }

    var fg: Color {
        switch self {
        case .primary: .csDarkText
        case .soft: .csSoftText
        case .danger: .csDangerText
        case .disabled: .csSecondary
        case .ok: .csOkFg
        default: .csText
        }
    }
}

/// Corners shared by both windows.
enum Corner {
    /// Buttons: 12 in the mini window and the main window alike (the main window's button corner radius
    /// matches the mini window's; before that a capsule in the main window).
    static let button: CGFloat = 12
}

/// The one pace of the app's motion: about 0.3 s, easing
/// into place without bouncing back; hover and press 0.15 s. With "Reduce motion" on, slides and
/// scales become fades (`Motion.slide` etc. check it).
enum Motion {
    static let move = Animation.smooth(duration: 0.3)
    /// How long a "Done · Undo" line stays before it goes, everywhere, Mac and phone (4 seconds).
    static let undo: Double = 4
    /// Such a line going: it fades and the ones under it move up smoothly; with
    /// Reduce Motion on, a short fade only.
    @MainActor static var removal: Animation {
        NSWorkspace.shared.accessibilityDisplayShouldReduceMotion ? .easeOut(duration: 0.18) : move
    }
    static let hover = Animation.easeOut(duration: 0.15)
    /// How long "✓ The window got it" stays before the card goes (about 1 second).
    static let delivered: Double = 1.0
    /// A permission card answered here stays this long as one line "{title} · Allowed" before the
    /// next one takes its place (a new card in the same place read as the
    /// old one not going away).
    static let handed: Double = 3.0

    @MainActor static var reduce: Bool { NSWorkspace.shared.accessibilityDisplayShouldReduceMotion }

    /// A page coming in from the right, going back out to the right (the mini window's own pages).
    @MainActor static var push: AnyTransition {
        reduce ? .opacity : .asymmetric(insertion: .move(edge: .trailing), removal: .move(edge: .trailing))
    }
    /// The list making way to the left while a page is on top.
    @MainActor static var pushedAside: AnyTransition {
        reduce ? .opacity : .asymmetric(insertion: .move(edge: .leading), removal: .move(edge: .leading))
    }
    /// The main window's pages and right pane: fading in a few points up from below.
    @MainActor static var page: AnyTransition {
        reduce ? .opacity : .asymmetric(insertion: .opacity.combined(with: .offset(y: 8)), removal: .opacity)
    }
    /// Something opened in place, or a new card: fading in from just above where it sits.
    @MainActor static var appear: AnyTransition {
        reduce ? .opacity : .asymmetric(insertion: .opacity.combined(with: .offset(y: -6)),
                                        removal: .opacity.combined(with: .scale(scale: 0.97, anchor: .top)))
    }
    /// A card laid over the window: growing into place from a little smaller.
    @MainActor static var overlay: AnyTransition {
        reduce ? .opacity : .opacity.combined(with: .scale(scale: 0.94))
    }
}

/// A button: no border, primary orange with near-black bold text; corners 12;
/// a little darker under the pointer and pressed, fading in 0.15 s.
struct PillStyle: ButtonStyle {
    var kind: PillKind = .gray
    var height: CGFloat = 36
    var font: CGFloat = 14
    /// Left and right padding; the status card's small "Connect phone" uses 12 to sit on the reach line.
    var hPad: CGFloat = 16
    func makeBody(configuration: Configuration) -> some View {
        PillBody(configuration: configuration, kind: kind, height: height, font: font, hPad: hPad)
    }
}

private struct PillBody: View {
    let configuration: ButtonStyleConfiguration
    let kind: PillKind
    let height: CGFloat
    let font: CGFloat
    let hPad: CGFloat
    @State private var hover = false
    @Environment(\.isEnabled) private var enabled
    @Environment(\.hold) private var hold
    @Environment(\.onInset) private var onInset

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: Corner.button, style: .continuous)
        let shade = configuration.isPressed ? 0.1 : hover && enabled && kind != .disabled ? 0.04 : 0
        // One line with its usual padding, else one line closer to the edges, else two lines: the
        // words are never made smaller and a word is not broken (2026-12-03 "Autoris / er").
        ViewThatFits(in: .horizontal) {
            configuration.label.lineLimit(1).fixedSize().padding(.horizontal, hPad)
            configuration.label.lineLimit(1).fixedSize().padding(.horizontal, min(hPad, 6))
            configuration.label.multilineTextAlignment(.center).padding(.horizontal, min(hPad, 6))
        }
            .font(.system(size: font, weight: kind.weight))
            .foregroundStyle(kind.fg)
            .frame(maxWidth: .infinity, minHeight: height, maxHeight: height)
            .background(shape.fill(kind.bg(onInset: onInset)))
            .overlay(shape.fill(Color.black.opacity(shade)).allowsHitTesting(false))
            .contentShape(shape)
            .onHover { hover = $0; hold?.over($0) }
            // Pressed: what it did shows.
            .onChange(of: configuration.isPressed) { _, down in if !down { hold?.over(false) } }
            .onDisappear { if hover { hold?.over(false) } }
            .animation(Motion.hover, value: shade)
            .animation(Motion.hover, value: kind)
    }
}

/// A button that sent something to Claude's window, in its place: a turning
/// wheel and "Sending "Allow"…" in the button's own colour while on its way, then a green tick
/// "✓ The window got it" once the window took it.
struct SendPill: View {
    enum Phase: Equatable { case sending, delivered }
    let label: String
    let phase: Phase
    var kind: PillKind = .gray
    var height: CGFloat = 36
    var font: CGFloat = 14
    /// What the sending line says; "Sending "{label}"…" unless given.
    var sendingText: String? = nil
    /// What the done line says; "The window got it" unless given (a new task: "Started").
    var doneText: String? = nil
    @Environment(\.onInset) private var onInset

    var body: some View {
        let done = phase == .delivered
        HStack(spacing: 7) {
            if done {
                Image(systemName: "checkmark").font(.system(size: font, weight: .bold)).transition(.scale.combined(with: .opacity))
            } else {
                Group { if kind == .primary { OrangeWheel(size: font - 1) } else { Spinner() } }.transition(.opacity)
            }
            // "Sending "Allow"…", a little smaller where it is tight, and "Sending…" where a longer
            // language still does not fit.
            let words = done ? doneText ?? L("send.delivered") : sendingText ?? L("send.sending %@", label)
            ViewThatFits(in: .horizontal) {
                Text(words).lineLimit(1)
                Text(words).font(.system(size: font * 0.85, weight: .semibold)).lineLimit(1)
                Text(done ? doneText ?? L("send.deliveredShort") : L("send.sendingShort")).lineLimit(1).minimumScaleFactor(0.85)
            }
                .contentTransition(.opacity)
        }
        .font(.system(size: font, weight: .semibold))
        .foregroundStyle(done ? Color.csOkFg : kind.fg)
        .padding(.horizontal, 12)
        .frame(maxWidth: .infinity, minHeight: height, maxHeight: height)
        .background(RoundedRectangle(cornerRadius: Corner.button, style: .continuous).fill(done ? Color.csOkBg : kind.bg(onInset: onInset)))
        .animation(Motion.move, value: phase)
        .accessibilityElement(children: .combine)
    }
}

/// Something at work: the system's own wheel, in its own grey; the green is
/// in the words beside it. `small` 16 points, `mini` 10.
struct Spinner: View {
    var size: ControlSize = .small
    var body: some View {
        ProgressView().controlSize(size).accessibilityHidden(true)
    }
}

/// On solid orange only, where the system's wheel can't be seen: a turning arc in the button's own dark.
/// It turns in Core Animation, not in SwiftUI: a SwiftUI `repeatForever`
/// laid the whole window out again on every frame, about a fifth of a CPU with the main window
/// open. Pictures (tests, ImageRenderer) draw the same arc standing still.
struct OrangeWheel: View {
    var size: CGFloat = 14
    var color: Color = .csDarkText
    var body: some View {
        Group {
            if WheelLayer.still {
                Circle()
                    .trim(from: 0.08, to: 0.78)
                    .stroke(color, style: StrokeStyle(lineWidth: max(1.6, size / 7), lineCap: .round))
            } else {
                WheelLayer(color: color)
            }
        }
        .frame(width: size, height: size)
        .accessibilityHidden(true)
    }
}

/// The small green wheel of a task at work: the same one in the conversation's line of
/// what it does now, beside the step going in the checklist, and on Home's and "Tasks"'s cards; one wheel a card.
struct RunWheel: View {
    var size: CGFloat = 13
    var body: some View { OrangeWheel(size: size, color: .csGreen) }
}

/// The arc as a layer turned by Core Animation: the turning costs the app nothing per frame.
private struct WheelLayer: NSViewRepresentable {
    /// Under tests and in pictures: drawn by SwiftUI, standing still.
    static let still = ProcessInfo.processInfo.environment["XCTestConfigurationFilePath"] != nil
    var color: Color = .csDarkText

    final class Host: NSView {
        let arc = CAShapeLayer()
        var color = NSColor(Color.csDarkText) { didSet { paint() } }
        override init(frame: NSRect) {
            super.init(frame: frame)
            wantsLayer = true
            layer?.addSublayer(arc)
            arc.fillColor = nil
            paint()
            arc.lineCap = .round
            arc.strokeStart = 0.08
            arc.strokeEnd = 0.78
        }
        required init?(coder: NSCoder) { nil }
        /// The colour as this light or dark look draws it.
        private func paint() {
            effectiveAppearance.performAsCurrentDrawingAppearance { arc.strokeColor = color.cgColor }
        }
        override func viewDidChangeEffectiveAppearance() {
            super.viewDidChangeEffectiveAppearance()
            paint()
        }
        override func layout() {
            super.layout()
            let b = bounds
            let w = max(1.6, min(b.width, b.height) / 7)
            arc.frame = b
            arc.lineWidth = w
            arc.path = CGPath(ellipseIn: b.insetBy(dx: w / 2, dy: w / 2), transform: nil)
            turn()
        }
        override func viewDidMoveToWindow() {
            super.viewDidMoveToWindow()
            turn()
        }
        private func turn() {
            guard window != nil, !Motion.reduce, arc.animation(forKey: "turn") == nil else { return }
            let a = CABasicAnimation(keyPath: "transform.rotation.z")
            a.fromValue = 0
            a.toValue = -2 * Double.pi   // clockwise
            a.duration = 0.8
            a.repeatCount = .infinity
            a.isRemovedOnCompletion = false
            arc.add(a, forKey: "turn")
        }
    }

    func makeNSView(context: Context) -> Host {
        let h = Host()
        h.color = NSColor(color)
        return h
    }
    func updateNSView(_ v: Host, context: Context) {}
}

/// Shaken left and right once each time `count` goes up: what did not reach the window
/// (the button shakes slightly, like a wrong password); still with "Reduce motion".
struct ShakeOnFail: ViewModifier {
    let count: Int
    func body(content: Content) -> some View {
        content
            .modifier(Shake(shakes: Motion.reduce ? 0 : CGFloat(count)))
            .animation(.easeInOut(duration: 0.45), value: count)
    }
}

private struct Shake: GeometryEffect {
    var shakes: CGFloat
    var animatableData: CGFloat {
        get { shakes }
        set { shakes = newValue }
    }
    func effectValue(size: CGSize) -> ProjectionTransform {
        ProjectionTransform(CGAffineTransform(translationX: 6 * sin(shakes * .pi * 4), y: 0))
    }
}

extension View {
    func shakeOnFail(_ count: Int) -> some View { modifier(ShakeOnFail(count: count)) }
}

/// A card: a white block on the page, no shadow and no border.
struct CardBox: ViewModifier {
    var radius: CGFloat = 20
    var fill: Color = .csCard
    @Environment(\.miniType) private var mini
    func body(content: Content) -> some View {
        content.background(RoundedRectangle(cornerRadius: MiniMetrics.radius(radius, mini: mini), style: .continuous).fill(fill))
    }
}

extension View {
    func cardBox(radius: CGFloat = 20, fill: Color = .csCard) -> some View { modifier(CardBox(radius: radius, fill: fill)) }
    /// A faint darker fill under the pointer.
    func hoverable(radius: CGFloat = 20) -> some View { modifier(Hover(radius: radius)) }
}

private struct Hover: ViewModifier {
    let radius: CGFloat
    @State private var on = false
    @Environment(\.miniType) private var mini
    func body(content: Content) -> some View {
        content
            .overlay(RoundedRectangle(cornerRadius: MiniMetrics.radius(radius, mini: mini), style: .continuous).fill(Color.black.opacity(on ? 0.04 : 0)).allowsHitTesting(false))
            .onHover { on = $0 }
            .animation(Motion.hover, value: on)
    }
}

extension Ring {
    /// A limit's colour: green, yellow from 75% used, red from 90% (as Claude). `pct` is what is left.
    static func color(pct: Int) -> Color {
        switch level(pct: pct) {
        case .ok: .csGreen
        case .low: .csYellow
        case .high, .out: .csRed
        }
    }
}

enum Fmt {
    nonisolated(unsafe) static let time: DateFormatter = {
        let f = DateFormatter()
        f.dateFormat = DateFormatter.dateFormat(fromTemplate: "jmm", options: 0, locale: .current)
        return f
    }()
    nonisolated(unsafe) static let weekday: DateFormatter = {
        let f = DateFormatter()
        f.setLocalizedDateFormatFromTemplate("EEE")
        return f
    }()

    /// "Nov 14", never "11/14".
    static let date: DateFormatter = {
        let f = DateFormatter()
        f.dateFormat = L("day.format")
        return f
    }()

    /// "62%", in French and Spanish "62 %".
    static func percent(_ n: Int) -> String { L("percent %lld", n) }

    /// A day: "Today", "Yesterday", else the date.
    static func day(_ d: Date) -> String { named(d) ?? date.string(from: d) }
    private static func named(_ d: Date) -> String? {
        Calendar.current.isDateInToday(d) ? L("day.today") : Calendar.current.isDateInYesterday(d) ? L("day.yesterday") : nil
    }

    /// A day and time: "Yesterday 17:40".
    static func dayTime(_ d: Date) -> String { tight(day(d) + " " + time.string(from: d)) }

    /// No space between two Chinese characters (a date followed by a Chinese word), only where Latin text meets Chinese.
    private static func tight(_ s: String) -> String { s.replacing(/([\u{3400}-\u{9FFF}]) ([\u{3400}-\u{9FFF}])/) { "\($0.1)\($0.2)" } }

    /// When something was: "Today 14:20", "Yesterday 21:40", longer ago the day alone, "Dec 1"; nil when not known.
    static func when(_ d: Date?) -> String? { d.map { named($0) == nil ? day($0) : dayTime($0) } }

    /// That in a sentence, "Started %@"; nil when not known. Where it does not come first, "Today" has no capital.
    static func with(_ key: String, _ d: Date?) -> String? {
        guard let d, let w = when(d) else { return nil }
        return tight(L(key, named(d) == nil || L(key, "~").hasPrefix("~") ? w : w.prefix(1).lowercased() + w.dropFirst()))
    }

    /// At the top right of every task: when it was started, "Today 14:20 Start". Never how long it waited or
    /// worked; nil when not known.
    static func started(_ d: Date?) -> String? { with("time.started %@", d) }

    /// The time at the top right of a task card: today only "14:20", "Yesterday" for yesterday, a dash for the day before yesterday, then "Dec 1" for earlier; no "Started" prefix, and from yesterday on no clock time.
    /// In a language where the dash word does not exist (English; the table has a dash) the day before yesterday also gets a date. Unknown: nothing. Only for this spot on the card; sentences still use `started`.
    static func corner(_ d: Date?, now: Date = Date(), dayBefore: String = L("day.dayBefore")) -> String? {
        guard let d else { return nil }
        let cal = Calendar.current
        let back = cal.dateComponents([.day], from: cal.startOfDay(for: d), to: cal.startOfDay(for: now)).day ?? 0
        switch back {
        case ...0: return time.string(from: d)
        case 1: return L("day.yesterday")
        case 2 where dayBefore != "-" && !dayBefore.isEmpty: return dayBefore
        default: return date.string(from: d)
        }
    }

    /// Beside a button or a ring there is no room for "Started yesterday 20:39": longer than `max`, "Yesterday 20:39"
    /// (the phone's `bareWhen`; where the word comes after the time it is short and stays).
    static func bare(_ s: String, max: Int, lead: String = L("time.started %@", "")) -> String {
        guard s.count > max, !lead.hasPrefix(" "), s.hasPrefix(lead) else { return s }
        return s.dropFirst(lead.count).prefix(1).uppercased() + s.dropFirst(lead.count + 1)
    }

    /// A folder's name without the date in front of it: "261105-PocketPane" → "PocketPane".
    static func project(_ name: String?) -> String {
        (name ?? "").trimmingCharacters(in: .whitespaces).replacing(/^\d{6,8}[-_ ]+(?=\S)/, with: "")
    }

    /// A Chinese title's last line is never one character alone: its last three stay together.
    static func noOrphan(_ s: String) -> String {
        guard s.count > 8, let m = s.firstMatch(of: /[\u{3400}-\u{9FFF}]{3}[。？！]?$/) else { return s }
        return s[..<m.range.lowerBound] + m.0.map(String.init).joined(separator: "\u{2060}")
    }

    /// Sentences one after the other: no space after 「。」.
    static func sentences(_ s: [String?]) -> String { s.compactMap { $0 }.joined(separator: " ").replacingOccurrences(of: "。 ", with: "。") }

    /// Words put one after the other with "·" between them: two spaces instead.
    static func flat(_ s: String) -> String { s.replacing(/\s*·\s*/, with: "  ") }

    /// How long something took or is quiet: minutes, then hours, then days.
    static func waited(_ m: Int) -> String {
        if m < 60 { return L("ago.min %lld", m) }
        if m < 60 * 24 { return L("ago.h %lld", m / 60) }
        return L("ago.d %lld", m / 60 / 24)
    }

    /// When a limit resets: today the time alone
    /// "Resets 10:20 AM" today, tomorrow "Resets tomorrow 10:20 AM", later the weekday and the time
    /// "Resets Friday 10:20 AM".
    static func reset(_ d: Date?) -> String? {
        guard let d else { return nil }
        let t = time.string(from: d)
        if Calendar.current.isDateInToday(d) { return L("quota.resetAt %@", t) }
        if Calendar.current.isDateInTomorrow(d) { return L("quota.resetTomorrow %@", t) }
        return L("quota.resetOn %@ %@", weekday.string(from: d), t)
    }

    /// Numbers written the way the app's language writes them (as on the phone: "1 204""3,5" in
    /// French), not by the Mac's region settings.
    nonisolated(unsafe) static let numLocale = Locale(identifier: Bundle.main.preferredLocalizations.first ?? "en")

    /// A count with the language's grouping: 1,204 · 1 204 · 1204 (Spanish groups from 10 000).
    static func num(_ n: Int, locale: Locale = numLocale) -> String { num(Double(n), digits: 0, locale: locale) }

    /// A number with at most `digits` decimals, none when whole: 3.5 · 3,5.
    static func num(_ x: Double, digits: Int, locale: Locale = numLocale) -> String {
        let f = NumberFormatter()
        f.locale = locale
        f.numberStyle = .decimal
        f.minimumFractionDigits = 0
        f.maximumFractionDigits = digits
        return f.string(from: NSNumber(value: x)) ?? String(x)
    }

    /// Tokens, short: 3 200 000 -> "320" + the 10^4 unit (wan) in Chinese, "3.2M" in English, "3,2M" in French; from 10^9 on "7.4B", "7,4 Md",
    /// in Spanish still "7390M" (it has no short word for it: its B is 10^12). The phone's `tokens`.
    static func tokens(_ n: Int) -> String {
        let zh = Locale.current.language.languageCode?.identifier == "zh"
        let ja = ["ja", "ko"].contains(Locale.current.language.languageCode?.identifier ?? "")
        func trim(_ x: Double) -> String { num(x, digits: x >= 100 ? 0 : 1) }
        if zh || ja {
            if n >= 100_000_000 { return trim(Double(n) / 100_000_000) + L("unit.yi") }
            // e.g. "5120" + wan, as the phone writes it: at most four digits, no comma in them.
            if n >= 10_000 { let x = Double(n) / 10_000; return (x >= 100 ? String(Int(x.rounded())) : trim(x)) + L("unit.wan") }
            return num(n)
        }
        let lang = Locale.current.language.languageCode?.identifier
        if n >= 1_000_000_000, lang != "es" { return trim(Double(n) / 1_000_000_000) + (lang == "fr" ? "\u{00a0}Md" : "B") }
        if n >= 999_500 { return trim(Double(n) / 1_000_000) + "M" }
        if n >= 1_000 { return num(Double(n) / 1_000, digits: 0) + "K" }
        return num(n)
    }
}
