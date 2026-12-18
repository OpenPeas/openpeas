// A picture Claude drew for the person is a line of the conversation, drawn in its place; one
// too big or not sent is a sentence; the page it is shown in keeps it apart. The same rules as the phone
// (apps/mobile/src/screens/task/drawing/page.test.ts, timeline.test.ts). Made-up conversations only.

import XCTest
@testable import CouchShip

@MainActor
final class DrawingTests: XCTestCase {
    private let svg = #"<svg width="100%" viewBox="0 0 680 340" role="img"><title>t</title><rect class="c-blue" x="40" y="40" width="200" height="44" rx="8"/></svg>"#

    private func messages(_ json: String) throws -> [Message] {
        try JSONDecoder().decode([Message].self, from: Data(json.utf8))
    }

    func testADrawingLineIsReadAndTheOnesNotSentAreSentences() throws {
        let ms = try messages(#"""
        [{"who":"note","kind":"drawing","outcome":"ok","text":"dot_layouts","code":"<div>A</div>","at":"2026-12-07T10:00:00Z"},
         {"who":"note","kind":"drawing","outcome":"too_big","text":"big_chart","at":"2026-12-07T10:01:00Z"},
         {"who":"note","kind":"drawing","outcome":"missing","text":"","at":"2026-12-07T10:02:00Z"},
         {"who":"note","kind":"drawing","outcome":"ok","text":"empty","at":"2026-12-07T10:03:00Z"},
         {"who":"note","kind":"drawing","outcome":"as_picture","text":"later","at":"2026-12-07T10:04:00Z"},
         {"who":"note","kind":"sticker","outcome":"ok","text":"x","at":"2026-12-07T10:05:00Z"}]
        """#)
        XCTAssertEqual(ms[0].shape, .drawing(.ok("<div>A</div>")))
        XCTAssertEqual(ms[1].shape, .drawing(.tooBig))
        XCTAssertEqual(ms[2].shape, .drawing(.missing))
        XCTAssertEqual(ms[3].shape, .drawing(.missing), "said to be there, came with nothing: a sentence, not a blank")
        XCTAssertEqual(ms[4].shape, .drawing(.missing), "what a newer computer says that this app does not know")
        XCTAssertEqual(ms[5].shape, .hidden, "a kind the app does not know is still not shown")
    }

    func testADrawingStandsWhereItWasDrawn() throws {
        let d = try JSONDecoder().decode(Detail.self, from: Data(#"""
        {"task_id":"t1","messages":[
          {"who":"you","via":"pc","text":"How to lay it out?","at":"2026-12-07T10:00:00Z"},
          {"who":"claude","mid":true,"text":"Let me draw it.","at":"2026-12-07T10:00:10Z"},
          {"who":"note","kind":"drawing","outcome":"ok","text":"dot_layouts","code":"<div>A</div>","at":"2026-12-07T10:00:10Z"},
          {"who":"claude","mid":true,"text":"Now the alignment.","at":"2026-12-07T10:00:30Z"},
          {"who":"note","kind":"drawing","outcome":"ok","text":"time_and_cost","code":"<div>B</div>","at":"2026-12-07T10:00:30Z"}],
         "steps":[{"kind":"read","file":"HomeRows.tsx","at":"2026-12-07T10:00:20Z"}]}
        """#.utf8))
        let items = Timeline.build(d, busy: true, window: "open", running: [])
        let shape: [String] = items.map {
            switch $0 {
            case .message(let m, _): if case .drawing = m.shape { "drawing:\(m.text)" } else { m.who }
            case .fold: "fold"
            default: "other"
            }
        }
        // The words that announce it, then the picture; what was done between two pictures after the first.
        XCTAssertEqual(shape, ["you", "claude", "drawing:dot_layouts", "fold", "claude", "drawing:time_and_cost"])
        // Each has a name of its own, and no time is written over a picture (it is nobody's words).
        XCTAssertEqual(Set(Timeline.ids(items)).count, items.count)
        let marks = Timeline.marks(items)
        XCTAssertNil(marks[2])
        XCTAssertNil(marks[5])
    }

    func testThePageKeepsWhatClaudeWroteApart() {
        let page = DrawingPage.html(code: svg, dark: true, lang: "zh-Hans")
        XCTAssertTrue(page.hasPrefix("<!doctype html>"))
        XCTAssertTrue(page.contains(#"<html data-mode="dark" class="" lang="zh-Hans">"#))
        XCTAssertTrue(page.contains(#"<div id="cs-drawing">\#(svg)</div>"#))
        XCTAssertTrue(page.contains(":root{--page-bg:#1C1C1E}"))
        XCTAssertNil(page.range(of: "\\{\\{[A-Z_]+\\}\\}", options: .regularExpression), "every blank filled")
        XCTAssertTrue(DrawingPage.html(code: svg, dark: false, lang: "\"><script>").contains(#"lang="en""#))
        // Only the few public places, nothing embedded, no form sent; scripts run.
        XCTAssertTrue(page.contains("default-src 'none'"))
        XCTAssertTrue(page.contains("script-src 'unsafe-inline' 'unsafe-eval' https://cdnjs.cloudflare.com https://cdn.jsdelivr.net https://unpkg.com https://esm.sh;"))
        for need in ["frame-src 'none'", "object-src 'none'", "base-uri 'none'", "form-action 'none'"] { XCTAssertTrue(page.contains(need), need) }
        // What Claude wrote is put in last: words in it that look like a blank stay as they are.
        let sly = "<p>{{BODY}} {{MODE}}</p>"
        XCTAssertTrue(DrawingPage.html(code: sly, dark: false, lang: "en").contains(#"<div id="cs-drawing">\#(sly)</div>"#))
        // A button that would send words for you is there and sends nothing.
        XCTAssertTrue(page.contains("window.sendPrompt = function () { post({ type: 'prompt' }); };"))
    }

    func testHeightBeforeItIsMeasured() {
        XCTAssertTrue(DrawingPage.isSVG(svg))
        XCTAssertFalse(DrawingPage.isSVG("<div><svg/></div>"))
        XCTAssertEqual(DrawingPage.estimate(svg, width: 680), 340)
        XCTAssertEqual(DrawingPage.estimate(svg, width: 340), 170)
        XCTAssertEqual(DrawingPage.estimate("<div>x</div>", width: 340), DrawingPage.guess)
        XCTAssertEqual(DrawingPage.estimate(svg, width: 0), DrawingPage.guess)
        XCTAssertEqual(DrawingPage.clamp(123.2), 124)
        XCTAssertEqual(DrawingPage.clamp(1e9), DrawingPage.maxHeight)
    }

    func testWhatThePageSaysBackIsReadNarrowly() {
        XCTAssertEqual(DrawingPage.read(#"{"type":"height","height":312}"#), .height(312))
        XCTAssertEqual(DrawingPage.read(#"{"type":"link","url":"https://couchship.com/x"}"#), .link(URL(string: "https://couchship.com/x")!))
        XCTAssertEqual(DrawingPage.read(#"{"type":"failed","what":"script"}"#), .failed)
        XCTAssertEqual(DrawingPage.read(#"{"type":"ready"}"#), .ready)
        for bad in ["", "x", "[]", #"{"type":"height"}"#, #"{"type":"height","height":-1}"#, #"{"type":"say","text":"x"}"#,
                    #"{"type":"prompt","text":"send this"}"#, #"{"type":"link","url":"javascript:alert(1)"}"#, #"{"type":"link","url":"file:///etc/passwd"}"#] {
            XCTAssertNil(DrawingPage.read(bad), bad)
        }
        XCTAssertNil(DrawingPage.read(42))
        XCTAssertNil(DrawingPage.webLink("tel:10086"))
        XCTAssertNil(DrawingPage.webLink("https:// evil.com"))
        XCTAssertNotNil(DrawingPage.webLink(" http://example.com/a "))
    }

    func testButtonsThatSendNothingAreTold() {
        XCTAssertTrue(DrawingPage.hasDeadButtons(#"<button onclick="sendPrompt('x')">A</button>"#))
        XCTAssertTrue(DrawingPage.hasDeadButtons(#"<form class="elicit"></form>"#))
        XCTAssertFalse(DrawingPage.hasDeadButtons(svg))
        XCTAssertFalse(DrawingPage.hasDeadButtons(#"<button onclick="step()">下一步</button>"#))  // zh-ok: Chinese UI text
    }
}
