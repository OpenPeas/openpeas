// Pictures pasted into the message box, and pictures and files sent with the words.

import AppKit
import SwiftUI
import XCTest
@testable import CouchShip

@MainActor
final class PastedPicturesTests: XCTestCase {
    private var dir: URL!
    private var pb: NSPasteboard!

    override func setUp() async throws {
        dir = FileManager.default.temporaryDirectory.appendingPathComponent("cs-1209-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        pb = NSPasteboard(name: NSPasteboard.Name("cs-1209-\(UUID().uuidString)"))
        pb.clearContents()
    }

    override func tearDown() async throws {
        pb.releaseGlobally()
        try? FileManager.default.removeItem(at: dir)
    }

    private func image() -> NSBitmapImageRep {
        NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: 4, pixelsHigh: 3, bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true,
                         isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
    }

    /// A screenshot on the clipboard (PNG, or only TIFF) becomes a picture of its own; two are two files.
    func testAPictureOnTheClipboardIsTaken() throws {
        pb.setData(image().representation(using: .png, properties: [:])!, forType: .png)
        let a = Picked.pasted(pb, dir: dir, now: Date(timeIntervalSince1970: 1_796_000_000))
        XCTAssertEqual(a.count, 1)
        XCTAssertTrue(Picked.isPicture(a[0]))
        XCTAssertEqual(NSBitmapImageRep(data: try Data(contentsOf: a[0]))?.pixelsWide, 4)

        pb.clearContents()
        pb.setData(image().tiffRepresentation!, forType: .tiff)
        let b = Picked.pasted(pb, dir: dir, now: Date(timeIntervalSince1970: 1_796_000_001))
        XCTAssertEqual(b.map(\.pathExtension), ["png"])
        XCTAssertNotEqual(a, b)
    }

    /// Words stay words, also when a picture of them is there too (Word, Excel); nothing is nothing.
    func testWordsOnTheClipboardArePastedAsWords() {
        XCTAssertEqual(Picked.pasted(pb, dir: dir), [])
        pb.setString("你好", forType: .string)  // zh-ok: Chinese UI text
        pb.setData(image().tiffRepresentation!, forType: .tiff)
        XCTAssertEqual(Picked.pasted(pb, dir: dir), [])
    }

    /// A file copied in the Finder: the file, not its name.
    func testAFileCopiedInTheFinderIsTheFile() throws {
        let f = dir.appendingPathComponent("a.pdf")
        try Data("x".utf8).write(to: f)
        pb.writeObjects([f as NSURL])
        XCTAssertEqual(Picked.pasted(pb, dir: dir).map(\.lastPathComponent), ["a.pdf"])
    }

    /// The line sent from here goes once the computer's own copy has the same words and all its files.
    func testTheSentLineGoesWhenTheConversationHasItAll() {
        let at = Date()
        let files = ["a.png", "c.pdf"].map { URL(fileURLWithPath: "/x/\($0)") }
        func has(_ text: String, _ images: [String], _ names: [String], line: String) -> Bool {
            var d = UIState.decode(Data(#"{"main":{"page":"task","task_id":"t","detail":{"task_id":"t","messages":[]}}}"#.utf8)).detail(for: "t").0
            d?.messages = [Message(who: "you", text: text, at: at.addingTimeInterval(2), via: "phone",
                                   images: images.map { MsgImage(id: "im_1", name: $0) }, attachments: names)]
            XCTAssertNotNil(d)
            return Outbox.inConversation(Outbox.Line(text: line, files: files, at: at, waitFrom: at), d)
        }
        XCTAssertTrue(has("看看", ["a.png"], ["c.pdf"], line: "看看"))  // zh-ok: Chinese UI text
        XCTAssertTrue(has("", ["a.png"], ["c.pdf"], line: ""), "files alone")
        XCTAssertFalse(has("看看", [], [], line: "看看"), "the same words said without them")  // zh-ok: Chinese UI text
        XCTAssertFalse(has("别的", ["a.png"], ["c.pdf"], line: "看看"))  // zh-ok: Chinese UI text
    }

    /// A picture in the conversation keeps its own shape within 220 × 160 and is never blown up.
    func testAPictureKeepsItsShape() {
        func z(_ w: Double, _ h: Double) -> CGSize { PictureThumb.size(NSImage(size: NSSize(width: w, height: h))) }
        XCTAssertEqual(z(440, 220), CGSize(width: 220, height: 110))
        XCTAssertEqual(z(320, 640), CGSize(width: 80, height: 160))
        XCTAssertEqual(z(40, 30), CGSize(width: 40, height: 30))
    }

    /// “Send now”: words with files are a sentence like any other; files alone have none.
    func testFilesAloneHaveNoSendNow() {
        let at = Date(), f = [URL(fileURLWithPath: "/x/a.png")]
        let words = Outbox.Line(text: "看看", files: f, at: at, waitFrom: at)  // zh-ok: Chinese UI text
        let alone = Outbox.Line(text: "", files: f, at: at, waitFrom: at)
        XCTAssertNil(words.file)
        XCTAssertEqual(alone.file, "a.png")
        XCTAssertEqual(SendNow.line([words, alone]), words.id)
    }
}

/// The message box with pictures and a file beside the words, and the same just sent; narrow and wide, light and dark.
/// `CS_LAYOUT_DIR` as for the sweep; `CS_PICTURES` (two paths, a comma between) draws those instead of plain ones.
@MainActor
final class ComposerPictures: XCTestCase {
    private var dir: String? { ProcessInfo.processInfo.environment["CS_LAYOUT_DIR"] }

    private func draw(_ name: String, _ size: CGSize, dark: Bool, _ v: some View) throws {
        let host = NSHostingView(rootView: v.padding(16).frame(width: size.width, height: size.height, alignment: .bottom).background(Color.csPage).foregroundStyle(Color.csText))
        let w = NSWindow(contentRect: NSRect(origin: .zero, size: size), styleMask: [.borderless], backing: .buffered, defer: false)
        w.appearance = NSAppearance(named: dark ? .darkAqua : .aqua)
        w.contentView = host
        for _ in 0..<8 { host.layoutSubtreeIfNeeded(); RunLoop.current.run(until: Date().addingTimeInterval(0.05)) }
        let rep = try XCTUnwrap(host.bitmapImageRepForCachingDisplay(in: host.bounds))
        host.cacheDisplay(in: host.bounds, to: rep)
        let url = URL(fileURLWithPath: "\(dir!)/\(Bundle.main.preferredLocalizations.first ?? "?")/i1209-\(name)\(dark ? "-dark" : "").png")
        try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        try rep.representation(using: .png, properties: [:])?.write(to: url)
        w.contentView = nil
    }

    private func pictures(_ at: URL) throws -> [URL] {
        if let p = ProcessInfo.processInfo.environment["CS_PICTURES"] { return p.split(separator: ",").map { URL(fileURLWithPath: String($0)) } }
        return try [(600, 320, NSColor.systemTeal), (300, 620, NSColor.systemIndigo)].enumerated().map { i, x in
            let img = NSImage(size: NSSize(width: x.0, height: x.1), flipped: false) { r in x.2.setFill(); r.fill(); return true }
            let u = at.appendingPathComponent("p\(i).png")
            try NSBitmapImageRep(data: XCTUnwrap(img.tiffRepresentation))!.representation(using: .png, properties: [:])!.write(to: u)
            return u
        }
    }

    func testPictures() async throws {
        guard dir != nil else { return }
        let tmp = FileManager.default.temporaryDirectory.appendingPathComponent("cs-1209p-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: tmp, withIntermediateDirectories: true)
        let pdf = tmp.appendingPathComponent("开户流程说明.pdf")  // zh-ok: Chinese UI text
        try Data("x".utf8).write(to: pdf)
        let files = try pictures(tmp) + [pdf]
        let task = TaskItem.decodeOne(#"{"id":"t1209","name":"开户改版","project":"shop-web","stage":"doing","busy":false,"window":"open","tier":"ask","model":"claude-opus-5-5"}"#)!  // zh-ok: Chinese UI text
        var s = UIState()
        s.mini.tasks = [task]
        let store = StateStore(client: CoreClient(socketPath: "/tmp/none", version: "0"))
        store.show(s)
        let d = UIState.decode(Data(#"{"main":{"page":"task","task_id":"t1209","detail":{"task_id":"t1209","messages":[{"who":"claude","text":"两版都画好了，你看要哪一版。"}]}}}"#.utf8)).detail(for: "t1209").0!  // zh-ok: Chinese UI text
        let at = Date()
        let line = Outbox.Line(text: "这两张哪张好？照着文件里的要求改。", files: files, at: at, waitFrom: at)  // zh-ok: Chinese UI text
        var bad = line
        bad.broken = true
        bad.badFile = "开户流程说明.pdf"  // zh-ok: Chinese UI text
        defer { Drafts.shared.files["t1209"] = nil; Drafts.shared.task["t1209"] = nil; try? FileManager.default.removeItem(at: tmp) }
        for dark in [false, true] {
            for width in [508.0, 980.0] {
                Drafts.shared.files["t1209"] = files
                Drafts.shared.task["t1209"] = "这两张哪张好？照着文件里的要求改。"  // zh-ok: Chinese UI text
                try draw("composer-\(Int(width))", CGSize(width: width, height: 240), dark: dark, Composer(store: store, taskId: "t1209"))
                for (n, l) in [("sent", line), ("unsent", bad)] {
                    try draw("\(n)-\(Int(width))", CGSize(width: width, height: 520), dark: dark,
                             TimelineBlock(detail: d, busy: false, window: "open", running: [], pending: [l]))
                }
            }
        }
    }
}
