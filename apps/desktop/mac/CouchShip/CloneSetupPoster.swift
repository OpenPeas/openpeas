// The last two: an address for it, then “I’m here” with the card to save and share — only his picture, his name and the code.

import AppKit
import CoreImage.CIFilterBuiltins
import SwiftUI
import UniformTypeIdentifiers

// ------------------------------------------------------------------ the address

struct CloneAddressScreen: View {
    let s: CloneState
    let flow: CloneFlow
    let ans: CloneAnswer
    let use: (String) -> Void
    @State private var at: Int?
    @FocusState private var typing: Bool

    static let site = "openpeas.com/u/"

    /// What else it could be: not the one in the box.
    private var others: [String] { Array(s.ideas.filter { $0 != ans.name }.prefix(3)) }

    var body: some View {
        if s.idOnPhone { onPhone } else { here }
    }

    /// The server gives IDs: the address is the ID, got on the phone. No box, no ideas; “I have one now” (the bar) asks again.
    private var onPhone: some View {
        VStack(spacing: 0) {
            CloneWordsHead(title: L("clone.address"), sub: L("clone.addressIdPhone"), s: s, flow: flow)
            CloneProblem(text: flow.problem).padding(.top, 22)
        }
        .fixedSize(horizontal: false, vertical: true)
        .accessibilityIdentifier("clone.address.idOnPhone")
    }

    private var here: some View {
        VStack(spacing: 0) {
            CloneWordsHead(title: L("clone.address"), sub: L("clone.addressSub"), s: s, flow: flow)
            field.padding(.top, 34)
            CloneFlowRows(gap: 10) {
                ForEach(Array(others.enumerated()), id: \.element) { i, n in ClonePill(text: n, keyed: at == i) { pick(n) } }
            }
            .frame(minHeight: 38).padding(.top, 18)
            .overlay { if s.looking, s.ideas.isEmpty { Text(L("clone.addressLooking")).font(.system(size: 15)).foregroundStyle(Color.csFaint) } }
            VStack(spacing: 4) {
                Text(L("clone.addressNote"))
                Text(L("clone.addressPublic"))
            }
            .font(.system(size: 15)).lineSpacing(4).foregroundStyle(Color.csFaint).multilineTextAlignment(.center).fixedSize(horizontal: false, vertical: true)
            .padding(.top, 22)
            CloneProblem(text: flow.problem)
        }
        .fixedSize(horizontal: false, vertical: true)
        .cloneKeys(CloneKeys(here: s.here, at: $at, cards: 0, columns: 1, press: others.map { n in { pick(n) } }, go: go, escape: flow.close), writing: typing)
        .onChange(of: s.ideas, initial: true) { _, i in ans.fill(i.first, flow) }
        .task { if await CloneKeyboard.settled() { typing = true } }
    }

    private func go() { if ans.check == .free, !ans.name.isEmpty { use(ans.name) } }
    /// From the list: asked for again, someone may have taken it meanwhile.
    private func pick(_ n: String) { ans.type(n, flow) }

    private var field: some View {
        VStack(spacing: 10) {
            HStack(spacing: 0) {
                Text(verbatim: Self.site).foregroundStyle(Color.csFaint).fixedSize()
                TextField("", text: Binding(get: { ans.name }, set: { ans.type($0, flow) }))
                    .textFieldStyle(.plain).fontWeight(.semibold).focused($typing)
                    .onSubmit(go).onKeyPress(.escape) { flow.close(); return .handled }
                    .accessibilityLabel(L("clone.address") + ", " + Self.site)
                if case .free = ans.check, !ans.name.isEmpty { mark(L("clone.addressFree"), .cloneOkDot, .cloneOk) }
                if case .looking = ans.check { Spinner() }
            }
            .font(.system(size: 22))
            .padding(.horizontal, 26).frame(height: 64)
            .background(Capsule(style: .circular).fill(Color.cloneCard).shadow(color: Color.csOrange.opacity(0.10), radius: 15, y: 10))
            .overlay(Capsule(style: .circular).strokeBorder(Color.csOrange, lineWidth: 2).allowsHitTesting(false))
            // What is wrong with it, under it: some say it in a whole sentence.
            if case .said(let w) = ans.check { mark(w, .csRed, .csRedText) }
        }
        .frame(maxWidth: 560)
    }

    private func mark(_ t: String, _ dot: Color, _ ink: Color) -> some View {
        HStack(spacing: 6) {
            Circle().fill(dot).frame(width: 8, height: 8)
            Text(t).font(.system(size: 15)).foregroundStyle(ink).fixedSize(horizontal: false, vertical: true)
        }
        .accessibilityElement(children: .combine)
    }
}

// ------------------------------------------------------------------ “I’m here”

struct ClonePosterScreen: View {
    let s: CloneState
    let flow: CloneFlow
    @State private var up = CloneStill.on || Motion.reduce
    @State private var copied = false
    @State private var saved: String?
    @State private var at: Int?
    @State private var share = ShareSpot()

    var body: some View {
        let p = s.poster ?? ("", "", "")
        ZStack(alignment: .topLeading) {
            ClonePoster(name: p.name, url: p.url)
                .clipShape(RoundedRectangle(cornerRadius: 36, style: .continuous))
                .scaleEffect(0.6, anchor: .topLeading)
                .frame(width: 324, height: 576, alignment: .topLeading)
                .background(RoundedRectangle(cornerRadius: 22, style: .continuous).fill(.white).shadow(color: CloneBlock.ink.opacity(0.16), radius: 35, y: 30))
                .opacity(up ? 1 : 0).offset(y: up ? 0 : 24).scaleEffect(up ? 1 : 0.97)
                .animation(.timingCurve(0.2, 0.8, 0.2, 1, duration: 0.9), value: up)
                .accessibilityElement(children: .ignore)
                .accessibilityLabel(L("clone.posterA11y %@ %@", p.name, p.address))
                .padding(.leading, 110).padding(.top, 52)
            words(p).frame(width: 400, alignment: .leading).frame(maxHeight: .infinity).padding(.leading, 520)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .cloneKeys(CloneKeys(here: s.here, at: $at, cards: 0, columns: 1, press: [copy, save, shareIt], go: { flow.next(s.here) }, escape: flow.close))
        .onAppear { up = true }
    }

    /// assets/mockups/clone-v1/mac-wake-9-poster.html: the address is written out, with “Copy” beside it; the one orange button
    /// is the way on, into the app.
    private func words(_ p: (name: String, address: String, url: String)) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 10) {
                Circle().fill(s.online ? Color.cloneOkDot : Color.csDotGray).frame(width: 9, height: 9)
                Text(L(s.online ? "clone.online" : "clone.offline")).wake(15, 21).foregroundStyle(s.online ? Color.cloneOk : Color.csSecondary)
            }
            Text(L("clone.here")).wake(38, 46, .semibold, track: -0.6).padding(.top, 10).accessibilityAddTraits(.isHeader)
            Text(Fmt.noOrphan(L("clone.hereSub"))).wake(18, 28).foregroundStyle(Color.csSecondary).padding(.top, 12)
            HStack(spacing: 12) {
                Text(verbatim: p.address).font(.system(size: 19, weight: .semibold)).lineLimit(1).minimumScaleFactor(0.6).textSelection(.enabled)
                    .frame(maxWidth: .infinity, alignment: .leading)
                Button(action: copy) {
                    Text(L(copied ? "clone.copied" : "clone.copy")).font(.system(size: 16, weight: .semibold)).lineLimit(1).fixedSize()
                        .padding(.horizontal, 20).frame(height: 44)
                        .background(Capsule(style: .circular).fill(Color.cloneCard).shadow(color: CloneBlock.ink.opacity(0.10), radius: 1.5, y: 1))
                        .contentShape(Capsule())
                }
                .buttonStyle(.plain).overlay(ring(0))
                .animation(CloneMotion.hover, value: copied)
            }
            .padding(.leading, 22).padding(.trailing, 10).frame(height: 64)
            .background(RoundedRectangle(cornerRadius: 20, style: .continuous).fill(Color.cloneSoft))
            .padding(.top, 26)
            HStack(spacing: 12) {
                Button(action: save) { Text(L("clone.save")).frame(maxWidth: .infinity) }.overlay(ring(1))
                Button(action: shareIt) { Text(L("clone.share")).frame(maxWidth: .infinity) }.background(share).overlay(ring(2))
            }
            .buttonStyle(CloneCapsule(kind: .gray, pad: 12, fills: true)).padding(.top, 14)
            if let saved { Text(saved).font(.system(size: 14)).foregroundStyle(Color.csSecondary).padding(.top, 10).transition(.opacity) }
            CloneProblem(text: flow.problem)
            Button { flow.next(s.here) } label: { Text(L("clone.enter")).frame(maxWidth: .infinity) }
                .buttonStyle(CloneCapsule(height: 56, font: 19, fills: true)).disabled(flow.sentFrom != nil).padding(.top, 44)
        }
        .fixedSize(horizontal: false, vertical: true)
    }

    /// The keys are on it.
    private func ring(_ i: Int) -> some View {
        Capsule(style: .circular).strokeBorder(Color.csText.opacity(at == i ? 0.55 : 0), lineWidth: 2).padding(-3).allowsHitTesting(false)
    }

    private var file: String { L("clone.posterFile %@", (s.poster?.name ?? "").replacingOccurrences(of: "/", with: "-")) + ".png" }

    private func save() {
        guard let p = s.poster, let png = ClonePoster.png(name: p.name, url: p.url) else { return }
        let o = NSSavePanel()
        o.nameFieldStringValue = file
        o.allowedContentTypes = [.png]
        o.directoryURL = FileManager.default.urls(for: .downloadsDirectory, in: .userDomainMask).first
        guard o.runModal() == .OK, let u = o.url else { return }
        do {
            try png.write(to: u)
            withAnimation(CloneMotion.move) { saved = L("clone.saved %@", u.lastPathComponent) }
        } catch { withAnimation(CloneMotion.move) { flow.problem = L("clone.saveFailed %@", error.localizedDescription) } }
    }

    /// The system's own sharing, with the picture and the link.
    private func shareIt() {
        guard let p = s.poster, let png = ClonePoster.png(name: p.name, url: p.url), let v = share.view else { return }
        let u = FileManager.default.temporaryDirectory.appendingPathComponent(file)
        guard (try? png.write(to: u)) != nil else { return }
        NSSharingServicePicker(items: [u, URL(string: p.url) as Any? ?? p.url]).show(relativeTo: v.bounds, of: v, preferredEdge: .minY)
    }

    private func copy() {
        guard let p = s.poster else { return }
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(p.address, forType: .string)
        copied = true
        Task {
            try? await Task.sleep(for: .seconds(2))
            copied = false
        }
    }
}

/// Where the sharing menu comes out of.
struct ShareSpot: NSViewRepresentable {
    private let box = Box()
    private final class Box { weak var view: NSView? }
    @MainActor var view: NSView? { box.view }
    func makeNSView(context: Context) -> NSView {
        let v = NSView()
        box.view = v
        return v
    }
    func updateNSView(_ v: NSView, context: Context) { box.view = v }
}

/// The card, 540 by 960, half of the picture saved (1080 by 1920, as tall as a phone). His picture, his name, the code;
/// CouchShip is only in the address the code has in it.
struct ClonePoster: View {
    let name: String
    let url: String

    private static func rgb(_ v: UInt32) -> Color { Color(.sRGB, red: Double((v >> 16) & 0xFF) / 255, green: Double((v >> 8) & 0xFF) / 255, blue: Double(v & 0xFF) / 255) }

    var body: some View {
        VStack(spacing: 0) {
            CloneFaceView(owner: name, look: CloneLook(color: 1), shadow: false)
                .frame(width: 194, height: 194)
                .background(Circle().fill(.white).padding(-6).shadow(color: Self.rgb(0x784614).opacity(0.14), radius: 26, y: 22))
                .padding(.top, 120)
            Text(verbatim: name).font(.system(size: 54, weight: .semibold)).tracking(-1.2).foregroundStyle(Color.csDarkText)
                .lineLimit(2).minimumScaleFactor(0.5).multilineTextAlignment(.center).padding(.horizontal, 40).padding(.top, 38)
            QRModules(text: url).fill(Color.csDarkText).frame(width: 280, height: 280)
                .frame(width: 344, height: 344)
                .background(RoundedRectangle(cornerRadius: 46, style: .continuous).fill(.white).shadow(color: Self.rgb(0x784614).opacity(0.10), radius: 25, y: 20))
                .padding(.top, 56)
            Spacer(minLength: 0)
        }
        .frame(width: 540, height: 960)
        .background(LinearGradient(stops: [.init(color: Self.rgb(0xFBE3CA), location: 0), .init(color: Self.rgb(0xFDF1E4), location: 0.38),
                                           .init(color: Self.rgb(0xFFFAF5), location: 0.7), .init(color: .white, location: 1)], startPoint: .top, endPoint: .bottom))
        .environment(\.colorScheme, .light)
    }

    @MainActor static func png(name: String, url: String) -> Data? {
        let r = ImageRenderer(content: ClonePoster(name: name, url: url))
        r.scale = 2
        r.isOpaque = true
        guard let i = r.cgImage else { return nil }
        return NSBitmapImageRep(cgImage: i).representation(using: .png, properties: [:])
    }
}

/// A QR code as squares, sharp at any size.
struct QRModules: Shape {
    let text: String

    func path(in r: CGRect) -> Path {
        let m = Self.modules(text)
        guard let n = m.first?.count, n > 0 else { return Path() }
        let u = min(r.width, r.height) / CGFloat(n)
        var p = Path()
        for (y, row) in m.enumerated() {
            for (x, on) in row.enumerated() where on {
                p.addRect(CGRect(x: r.minX + CGFloat(x) * u, y: r.minY + CGFloat(y) * u, width: u + 0.02, height: u + 0.02))
            }
        }
        return p
    }

    /// Rows from the top, without the white edge around it.
    static func modules(_ text: String) -> [[Bool]] {
        let f = CIFilter.qrCodeGenerator()
        f.message = Data(text.utf8)
        f.correctionLevel = "M"
        guard let out = f.outputImage, let cg = CIContext(options: [.useSoftwareRenderer: true]).createCGImage(out, from: out.extent) else { return [] }
        let w = cg.width, h = cg.height
        var px = [UInt8](repeating: 255, count: w * h)
        guard let c = CGContext(data: &px, width: w, height: h, bitsPerComponent: 8, bytesPerRow: w, space: CGColorSpaceCreateDeviceGray(), bitmapInfo: CGImageAlphaInfo.none.rawValue) else { return [] }
        c.interpolationQuality = .none
        c.draw(cg, in: CGRect(x: 0, y: 0, width: w, height: h))
        let all = (0..<h).map { y in (0..<w).map { x in px[y * w + x] < 128 } }
        let rows = all.indices.filter { all[$0].contains(true) }, cols = (0..<w).filter { x in all.contains { $0[x] } }
        guard let a = rows.first, let b = rows.last, let l = cols.first, let e = cols.last else { return [] }
        return all[a...b].map { Array($0[l...e]) }
    }
}
