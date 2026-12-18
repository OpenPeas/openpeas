// The status cards' top line (StatusTop): in every language, at the main window's and the menu bar's
// card widths, the words stay whole. 2026-11-23 the one-line version squeezed
// 「No phone connected yet」 to a letter a line in the main window's 360-wide middle column.

import AppKit
import SwiftUI
import XCTest
@testable import CouchShip

final class StatusTopTests: XCTestCase {
    /// Inside the cards' 16pt side padding: main window middle column 360 (HomePage), menu bar
    /// window 360 less its 10pt margins (MiniView); 280 for a margin of safety.
    private let widths: [CGFloat] = [360 - 32, MiniMetrics.width - 20 - 32, 280]
    private let langs = ["en", "zh-Hans", "ja", "ko", "fr", "es"]

    private func lang(_ code: String) throws -> Bundle {
        let path = try XCTUnwrap(Bundle.main.path(forResource: code, ofType: "lproj"), "\(code).lproj in the app")
        return try XCTUnwrap(Bundle(path: path))
    }

    @MainActor private func height(_ v: StatusTop, width: CGFloat) -> CGFloat {
        let host = NSHostingView(rootView: v.frame(width: width).fixedSize(horizontal: false, vertical: true))
        host.frame = NSRect(x: 0, y: 0, width: width, height: 1000)
        host.layoutSubtreeIfNeeded()
        return host.fittingSize.height
    }

    @MainActor func testWordsStayWholeInEveryLanguage() throws {
        for code in langs {
            let b = try lang(code)
            let cases: [(String, StatusTop)] = [
                ("no phone", StatusTop(reach: Lin(b, code, "phone.none"), dot: .gray,
                                       connectTitle: Lin(b, code, "phone.connect"))),
                ("phone ok", StatusTop(reach: Lin(b, code, "mini.phoneOk"), dot: .green)),
                ("server down", StatusTop(reach: Lin(b, code, "mini.serverDown"), dot: .gray)),
            ]
            for (name, v) in cases {
                for w in widths {
                    let h = height(v, width: w)
                    // One line is about 26 (the button), two lines about 36; at the cards' real
                    // widths no more than 60. At 280 (narrower than any card, a margin of safety) a
                    // long reach line may take three lines beside the button. A column of letters
                    // squeezed a letter a line is hundreds.
                    let most: CGFloat = w < 300 ? 90 : 60
                    XCTAssertLessThanOrEqual(h, most, "\(code) \(name) at width \(w): \(h)pt tall, the words are squeezed")
                }
            }
        }
    }
}
