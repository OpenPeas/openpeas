// Devices: APN3 a card over the main window; devices in Settings. The first run is in FirstRun.swift.

import CoreImage.CIFilterBuiltins
import SwiftUI
import UserNotifications

@MainActor func act(_ store: StateStore, _ a: [String: Any]) { store.act(a) }

/// “Done” and “Not me, disconnect”: the background starts over once right after the scan (to reach the
/// phone), so a click in those seconds is sent again until it is taken.
@MainActor func actUntilTaken(_ store: StateStore, _ type: String) async {
    guard let body = try? JSONSerialization.data(withJSONObject: ["type": type]) else { return }
    for _ in 0..<40 {
        if (try? await store.client.action(json: body)) != nil { return }
        try? await Task.sleep(for: .milliseconds(500))
    }
}

/// A QR code drawn here from the text (Core Image), crisp at any size.
struct QRView: View {
    let text: String
    let size: CGFloat
    var body: some View {
        Image(nsImage: Self.image(text, size: size)).interpolation(.none).resizable()
            .frame(width: size, height: size)
            .padding(8).background(RoundedRectangle(cornerRadius: 10).fill(Color.white))
            .accessibilityLabel(L("a11y.qr"))
    }
    static func image(_ text: String, size: CGFloat) -> NSImage {
        let f = CIFilter.qrCodeGenerator()
        f.message = Data(text.utf8)
        f.correctionLevel = "M"
        guard let out = f.outputImage else { return NSImage() }
        let rep = NSCIImageRep(ciImage: out)
        let img = NSImage(size: rep.size)
        img.addRepresentation(rep)
        return img
    }
}

/// APN3 (DAPN3, DAPN3Wait): a new phone wants this computer; allow only when the 6 digits match.
struct AskCard: View {
    let store: StateStore
    let ask: AskState
    let email: String?
    /// “Not now”: closes the box without answering (the request stays in
    /// “Waiting on you” as a card, which opens this box again). No button when not given.
    var close: (() -> Void)? = nil

    private var canAllow: Bool { ask.checkState == "ready" || ask.checkState == "none" }

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            HStack(alignment: .firstTextBaseline, spacing: 12) {
                Text(L("apn3.title %@", ask.phone)).font(.system(size: 17, weight: .bold)).fixedSize(horizontal: false, vertical: true)
                Spacer(minLength: 0)
                if let close {
                    Button(L("apn3.later"), action: close)
                        .buttonStyle(.plain).font(.system(size: 13, weight: .semibold)).foregroundStyle(Color.csSecondary).fixedSize()
                }
            }
            Text(email.map { L("apn3.body %@ %@", PairText.method(ask.method), $0) } ?? L("apn3.bodyNoEmail %@", PairText.method(ask.method)))
                .font(.system(size: 13)).foregroundStyle(Color.csSecondary).fixedSize(horizontal: false, vertical: true)
            VStack(spacing: 6) {
                // “these 6 digits” only once they're there.
                if ask.checkState == "ready" || ask.checkState == "mismatch" {
                    Text(L("apn3.check")).font(.system(size: 12, weight: .semibold)).foregroundStyle(Color.csSecondary)
                } else if ask.checkState != "none" {
                    Text(L("apn3.checkWait")).font(.system(size: 12, weight: .semibold)).foregroundStyle(Color.csSecondary)
                }
                switch ask.checkState {
                case "ready":
                    Text(verbatim: ask.code ?? "").font(.system(size: 28, weight: .bold, design: .monospaced)).tracking(4)
                case "mismatch":
                    Text(L("apn3.mismatch")).font(.system(size: 14, weight: .bold)).foregroundStyle(Color.csRedText)
                default:
                    ProgressView().controlSize(.small)
                    Text(L("apn3.wait")).font(.system(size: 12)).foregroundStyle(Color.csSecondary).multilineTextAlignment(.center)
                }
            }
            .frame(maxWidth: .infinity).padding(16)
            .background(RoundedRectangle(cornerRadius: 16, style: .continuous).fill(Color.csInset))
            Text(L("apn3.small")).font(.system(size: 12)).foregroundStyle(Color.csSecondary).fixedSize(horizontal: false, vertical: true)
            // what “Don’t allow” does, and where to change it later.
            Text(L("apn3.denyNote")).font(.system(size: 12)).foregroundStyle(Color.csSecondary).fixedSize(horizontal: false, vertical: true)
            HStack(spacing: 10) {
                Button(L("apn3.deny")) { store.act(["type": "decide", "allow": false]) }.buttonStyle(PillStyle(kind: .gray, height: 40, font: 15))
                Button(L("apn3.allow")) { store.act(["type": "decide", "allow": true]) }
                    .buttonStyle(PillStyle(kind: canAllow ? .primary : .disabled, height: 40, font: 15))
                    .disabled(!canAllow)
                    .help(canAllow ? "" : L("apn3.allowWait"))
            }
            if !canAllow {
                // why “Allow” can't be clicked yet.
                Text(L("apn3.allowWait")).font(.system(size: 12)).foregroundStyle(Color.csSecondary)
                    .frame(maxWidth: .infinity, alignment: .trailing)
            }
        }
        .padding(26).frame(width: 420)
        .background(RoundedRectangle(cornerRadius: 24, style: .continuous).fill(Color.csCard).shadow(color: .black.opacity(0.25), radius: 30, y: 10))
    }
}
