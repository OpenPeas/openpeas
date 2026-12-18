// My own picture, put there on the computer: before the first
// question when there is none yet, and from the card on top of Settings. “Move and Scale” comes first:
// framed on the face, moved and sized by hand; then it is made as small as the phone makes it (256 a side, a JPEG of at
// most 40 KB); the core seals it and sends it on.

import AppKit
import SwiftUI
import UniformTypeIdentifiers
import Vision

enum FacePick {
    static let side = 256
    static let most = 40 * 1024

    @MainActor static func ask() -> URL? {
        let o = NSOpenPanel()
        o.allowedContentTypes = [.image]
        o.canChooseDirectories = false
        o.allowsMultipleSelection = false
        return o.runModal() == .OK ? o.url : nil
    }

    /// The picture to send, off the main thread; nil: not a picture that can be read.
    static func make(_ u: URL) async -> Data? {
        await Task.detached(priority: .userInitiated) {
            let open = u.startAccessingSecurityScopedResource()
            defer { if open { u.stopAccessingSecurityScopedResource() } }
            return CGImageSourceCreateWithURL(u as CFURL, nil).flatMap(make)
        }.value
    }

    static func make(_ s: CGImageSource) -> Data? {
        guard let i = upright(s) else { return nil }
        return encode(i, square(CGSize(width: i.width, height: i.height), face: face(i)))
    }

    /// Turned the right way up, and no larger than the face is looked for in (and than “Move and Scale” shows).
    static func upright(_ s: CGImageSource) -> CGImage? {
        let how: [CFString: Any] = [kCGImageSourceCreateThumbnailFromImageAlways: true, kCGImageSourceCreateThumbnailWithTransform: true, kCGImageSourceThumbnailMaxPixelSize: 1600]
        guard let i = CGImageSourceCreateThumbnailAtIndex(s, 0, how as CFDictionary), min(i.width, i.height) >= 16 else { return nil }
        return i
    }

    /// The square `r` (pixels, from the top left) of it, 256 a side and at most 40 KB; a size smaller when it will not go under.
    static func encode(_ i: CGImage, _ r: CGRect) -> Data? {
        guard let cut = i.cropping(to: r.integral.intersection(CGRect(x: 0, y: 0, width: i.width, height: i.height))) else { return nil }
        for px in [side, side * 4 / 5, side * 3 / 5] {
            guard let c = CGContext(data: nil, width: px, height: px, bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue) else { return nil }
            let all = CGRect(x: 0, y: 0, width: px, height: px)
            // See-through pictures stand on white, not on black.
            c.setFillColor(.white)
            c.fill(all)
            c.interpolationQuality = .high
            c.draw(cut, in: all)
            guard let small = c.makeImage() else { return nil }
            for q in [0.85, 0.7, 0.55, 0.4, 0.25] {
                if let d = NSBitmapImageRep(cgImage: small).representation(using: .jpeg, properties: [.compressionFactor: q]), d.count <= most { return d }
            }
        }
        return nil
    }

    enum Chosen { case jpeg(Data), bad, cancel }

    /// The file, then “Move and Scale” on it: framed on the face to start with,
    /// moved, made larger or smaller by hand; Choose makes the picture, Cancel leaves things as they were.
    @MainActor static func choose(_ u: URL) async -> Chosen {
        let found: (CGImage, CGRect)? = await Task.detached(priority: .userInitiated) {
            let open = u.startAccessingSecurityScopedResource()
            defer { if open { u.stopAccessingSecurityScopedResource() } }
            guard let i = CGImageSourceCreateWithURL(u as CFURL, nil).flatMap(upright) else { return nil }
            return (i, square(CGSize(width: i.width, height: i.height), face: face(i)))
        }.value
        guard let found else { return .bad }
        let (i, start) = found
        guard let r = await FaceCropSheet.run(i, start: start) else { return .cancel }
        guard let d = await Task.detached(priority: .userInitiated, operation: { encode(i, r) }).value else { return .bad }
        return .jpeg(d)
    }

    /// The largest face, from the top left, in pixels.
    private static func face(_ i: CGImage) -> CGRect? {
        let ask = VNDetectFaceRectanglesRequest()
        try? VNImageRequestHandler(cgImage: i).perform([ask])
        let w = CGFloat(i.width), h = CGFloat(i.height)
        return (ask.results ?? []).map(\.boundingBox).max { $0.width * $0.height < $1.width * $1.height }
            .map { CGRect(x: $0.minX * w, y: (1 - $0.maxY) * h, width: $0.width * w, height: $0.height * h) }
    }

    /// What is kept of it: as much as fits in a square, the face in its middle; a small face comes nearer. No face: the middle.
    static func square(_ s: CGSize, face: CGRect?) -> CGRect {
        let whole = min(s.width, s.height)
        guard let f = face else { return CGRect(x: ((s.width - whole) / 2).rounded(), y: ((s.height - whole) / 2).rounded(), width: whole, height: whole) }
        let d = min(whole, max(f.width, f.height) * 3).rounded(.down)
        let x = min(max(0, f.midX - d / 2), s.width - d), y = min(max(0, f.midY - d / 2), s.height - d)
        return CGRect(x: x.rounded(.down), y: y.rounded(.down), width: d, height: d)
    }
}

extension CloneFace {
    /// Hands it to the core; what went wrong comes back, to be said where it was tapped. nil takes the picture away.
    func put(_ jpeg: Data?, _ flow: CloneFlow) async -> String? {
        let r = await flow.send("profile.set", ["avatar_jpeg_b64": jpeg.map { $0.base64EncodedString() as Any } ?? NSNull()], timeout: 45)
        guard r.ok else { return Self.said(r) }
        image = jpeg.flatMap(NSImage.init(data:))
        trying = nil
        return nil
    }
    static func said(_ r: CloneReply) -> String { r.error == "terms" ? L("face.terms") : r.text ?? L("clone.err.failed") }

    /// Whether I have one. The state may not know yet this soon after the phone was connected: the core asks the server now.
    func look(_ store: StateStore) async {
        guard image == nil else { return }
        let r = try? await store.client.action(json: Data(#"{"type":"profile.avatar"}"#.utf8))
        if image == nil, let b = r?["jpeg_b64"] as? String, let d = Data(base64Encoded: b), let i = NSImage(data: d) { image = i }
    }
}

/// “First, add a photo of you”: under the picture itself, which turns into the one picked.
struct ClonePhotoScreen: View {
    let s: CloneState
    let flow: CloneFlow
    let pick: ClonePhoto
    @State private var at: Int?

    var body: some View {
        let has = pick.jpeg != nil
        VStack(spacing: 0) {
            Text(L(has ? "face.sure" : "face.title")).wake(38, 46, .semibold, track: -0.6).accessibilityAddTraits(.isHeader).padding(.top, 56)
            Text(Fmt.noOrphan(L(has ? "face.sureSub" : "face.sub"))).wake(18, 28).foregroundStyle(Color.csSecondary).padding(.top, 12).frame(maxWidth: 560)
            CloneButton(title: L(pick.saving ? "face.saving" : has ? "face.use" : "face.choose"), off: busy, wide: true, tap: go).padding(.top, 40)
            CloneLink(title: L(has ? "face.other" : "face.skip"), keyed: at == 0, tap: second).disabled(busy).padding(.top, 10)
            CloneProblem(text: pick.problem ?? flow.problem)
        }
        .multilineTextAlignment(.center).fixedSize(horizontal: false, vertical: true)
        .cloneKeys(CloneKeys(here: s.here, at: $at, cards: 0, columns: 1, press: [second], go: go, escape: flow.close))
    }

    private var busy: Bool { pick.saving || flow.sentFrom != nil }
    private func go() {
        guard !busy else { return }
        guard let j = pick.jpeg else { return pick.take(FacePick.ask()) }
        pick.saving = true
        pick.problem = nil
        Task {
            let wrong = await CloneFace.shared.put(j, flow)
            pick.saving = false
            withAnimation(CloneMotion.move) { pick.problem = wrong }
            if wrong == nil { flow.next(s.here) }
        }
    }
    private func second() {
        guard !busy else { return }
        if pick.jpeg != nil { pick.take(FacePick.ask()) } else { flow.next(s.here) }
    }
}

/// The picture being chosen in the waking, until it is handed over.
@MainActor
@Observable
final class ClonePhoto {
    /// “First, add a photo of you” is showing, in place of “Hi, I’m awake”.
    var on = false
    var over = false
    var saving = false
    var problem: String?
    private(set) var jpeg: Data?

    func take(_ u: URL?) {
        guard let u, !saving else { return }
        Task {
            let got = await FacePick.choose(u)
            withAnimation(CloneMotion.move) {
                switch got {
                case .cancel: return
                case .bad: problem = L("face.bad")
                case .jpeg(let d):
                    problem = nil
                    jpeg = d
                    CloneFace.shared.trying = NSImage(data: d)
                }
            }
        }
    }
    /// Screenshots: one was picked.
    func pose() { jpeg = Data() }
    /// Left without it: the picture is what it was.
    func drop() {
        on = false
        jpeg = nil
        problem = nil
        CloneFace.shared.trying = nil
    }
}

/// Dropped anywhere on the page while a picture is asked for.
struct ClonePhotoDrop: ViewModifier {
    @Bindable var pick: ClonePhoto
    func body(content: Content) -> some View {
        if pick.on {
            content.dropDestination(for: URL.self) { u, _ in
                pick.take(u.first)
                return !u.isEmpty
            } isTargeted: { pick.over = $0 }
        } else { content }
    }
}

// MARK: - “Move and Scale”

/// Where the picture sits under the circle (diameter `d`): `s` points a pixel, its top left at `ox, oy` from the circle's.
/// It always covers the circle; at the least it just covers it, at the most 6 times that (as on the phone, cropMath.ts).
struct FaceFrame: Equatable {
    var s: Double, ox: Double, oy: Double

    static func least(_ w: Double, _ h: Double, _ d: Double) -> Double { d / min(w, h) }
    static func most(_ w: Double, _ h: Double, _ d: Double) -> Double { least(w, h, d) * 6 }

    /// Kept in bounds.
    func held(_ w: Double, _ h: Double, _ d: Double) -> FaceFrame {
        let s = min(Self.most(w, h, d), max(Self.least(w, h, d), s))
        return FaceFrame(s: s, ox: min(0, max(d - w * s, ox)), oy: min(0, max(d - h * s, oy)))
    }
    /// The square `r` of the picture (pixels) filling the circle.
    static func showing(_ r: CGRect, _ w: Double, _ h: Double, _ d: Double) -> FaceFrame {
        let s = d / max(1, Double(r.width))
        return FaceFrame(s: s, ox: -Double(r.minX) * s, oy: -Double(r.minY) * s).held(w, h, d)
    }
    /// Larger or smaller by `k`, the point `at` (from the circle's top left) staying where it is.
    func zoomed(_ k: Double, at: CGPoint, _ w: Double, _ h: Double, _ d: Double) -> FaceFrame {
        let to = min(Self.most(w, h, d), max(Self.least(w, h, d), s * k))
        let px = (at.x - ox) / s, py = (at.y - oy) / s
        return FaceFrame(s: to, ox: at.x - px * to, oy: at.y - py * to).held(w, h, d)
    }
    /// What the circle holds, in pixels from the picture's top left.
    func cut(_ d: Double) -> CGRect { CGRect(x: -ox / s, y: -oy / s, width: d / s, height: d / s) }
}

/// Shown as a sheet on the window in front (or a window of its own when there is none); nil: Cancel.
@MainActor
enum FaceCropSheet {
    static func run(_ i: CGImage, start: CGRect) async -> CGRect? {
        await withCheckedContinuation { (k: CheckedContinuation<CGRect?, Never>) in
            let parent = NSApp.keyWindow ?? NSApp.mainWindow
            var w: NSWindow?
            var said = false
            let host = NSHostingController(rootView: FaceCropView(image: i, start: start) { r in
                guard !said, let w else { return }
                said = true
                if let p = w.sheetParent { p.endSheet(w) } else { w.close() }
                k.resume(returning: r)
            })
            let win = NSWindow(contentViewController: host)
            win.styleMask = parent == nil ? [.titled, .closable] : [.titled]
            win.title = L("face.cropTitle")
            win.isReleasedWhenClosed = false
            w = win
            if let parent { parent.beginSheet(win) } else {
                win.center()
                win.level = .floating
                win.makeKeyAndOrderFront(nil)
                NSApp.activate(ignoringOtherApps: true)
            }
        }
    }
}

private struct FaceCropView: View {
    let image: CGImage
    let start: CGRect
    let done: (CGRect?) -> Void
    @State private var at = FaceFrame(s: 1, ox: 0, oy: 0)
    @State private var from: FaceFrame?
    @State private var ready = false
    private let d: Double = 280
    private let edge: Double = 36
    private var w: Double { Double(image.width) }
    private var h: Double { Double(image.height) }

    var body: some View {
        VStack(spacing: 18) {
            Text(L("face.cropTitle")).font(.system(size: 15, weight: .semibold)).foregroundStyle(Color.csText).accessibilityAddTraits(.isHeader)
            stage
            zoom
            HStack(alignment: .bottom, spacing: 28) {
                small(48, L("face.inList"))
                small(36, L("face.inChat"))
            }
            HStack(spacing: 10) {
                Spacer()
                Button(L("face.cropCancel")) { done(nil) }.keyboardShortcut(.cancelAction).controlSize(.large)
                Button(L("face.cropChoose")) { done(at.cut(d)) }.keyboardShortcut(.defaultAction).controlSize(.large)
            }
        }
        .padding(24)
        .frame(width: d + 2 * edge + 48)
        .onAppear {
            guard !ready else { return }
            ready = true
            at = FaceFrame.showing(start, w, h, d)
        }
    }

    /// The picture, dimmed outside the circle; dragged to move it, pinched (or double-clicked) to size it.
    private var stage: some View {
        let side = d + 2 * edge
        return ZStack(alignment: .topLeading) {
            Color.black
            Image(decorative: image, scale: 1).resizable().interpolation(.high)
                .frame(width: w * at.s, height: h * at.s)
                .offset(x: edge + at.ox, y: edge + at.oy)
            Path { p in
                p.addRect(CGRect(x: 0, y: 0, width: side, height: side))
                p.addEllipse(in: CGRect(x: edge, y: edge, width: d, height: d))
            }
            .fill(Color.black.opacity(0.55), style: FillStyle(eoFill: true))
            Circle().strokeBorder(Color.white.opacity(0.6), lineWidth: 1).frame(width: d, height: d).offset(x: edge, y: edge)
        }
        .frame(width: side, height: side, alignment: .topLeading)
        .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
        .contentShape(Rectangle())
        .gesture(DragGesture(minimumDistance: 1).onChanged { g in
            let b = from ?? at
            if from == nil { from = at }
            at = FaceFrame(s: b.s, ox: b.ox + g.translation.width, oy: b.oy + g.translation.height).held(w, h, d)
        }.onEnded { _ in from = nil })
        .simultaneousGesture(MagnifyGesture().onChanged { g in
            let b = from ?? at
            if from == nil { from = at }
            at = b.zoomed(g.magnification, at: CGPoint(x: d / 2, y: d / 2), w, h, d)
        }.onEnded { _ in from = nil })
        .onTapGesture(count: 2) { p in
            let least = FaceFrame.least(w, h, d)
            let k = at.s > least * 1.05 ? least / at.s : least * 2.5 / at.s
            withAnimation(.easeOut(duration: 0.2)) { at = at.zoomed(k, at: CGPoint(x: p.x - edge, y: p.y - edge), w, h, d) }
        }
        .accessibilityElement().accessibilityLabel(L("face.cropTitle"))
    }

    /// The same thing with a slider, for a mouse without a trackpad.
    private var zoom: some View {
        let least = FaceFrame.least(w, h, d), most = FaceFrame.most(w, h, d)
        return HStack(spacing: 10) {
            Image(systemName: "photo").font(.system(size: 11)).foregroundStyle(Color.csSecondary)
            Slider(value: Binding(get: { min(most, max(least, at.s)) }, set: { at = at.zoomed($0 / at.s, at: CGPoint(x: d / 2, y: d / 2), w, h, d) }), in: least...most)
                .accessibilityLabel(L("face.zoom"))
            Image(systemName: "photo").font(.system(size: 17)).foregroundStyle(Color.csSecondary)
        }
        .frame(width: d)
    }

    /// How large others see it: in the list of contacts, in a chat.
    private func small(_ size: Double, _ say: String) -> some View {
        let k = size / d
        return VStack(spacing: 6) {
            ZStack(alignment: .topLeading) {
                Image(decorative: image, scale: 1).resizable().interpolation(.high)
                    .frame(width: w * at.s * k, height: h * at.s * k)
                    .offset(x: at.ox * k, y: at.oy * k)
            }
            .frame(width: size, height: size, alignment: .topLeading)
            .clipShape(Circle())
            Text(say).font(.system(size: 11)).foregroundStyle(Color.csSecondary)
        }
    }
}
