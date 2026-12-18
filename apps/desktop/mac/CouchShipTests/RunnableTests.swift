// Which code gets “Run” and what it runs. The cases are the phone's
// (docs/protocol/samples/runnable/cases.json, apps/mobile/src/ui/runnable.test.ts), so that both say the same.

import XCTest
@testable import CouchShip

final class RunnableTests: XCTestCase {
    private struct Cases: Decodable {
        struct Block: Decodable { let lang: String; let text: String; let run: String? }
        struct Inline: Decodable { let text: String; let run: String? }
        struct Message: Decodable { let text: String; let run: [String] }
        let blocks: [Block]
        let inline: [Inline]
        let messages: [Message]
    }

    private func cases() throws -> Cases {
        let url = LaunchRepo.root.appendingPathComponent("docs/protocol/samples/runnable/cases.json")
        return try JSONDecoder().decode(Cases.self, from: Data(contentsOf: url))
    }

    /// a block marked as a command, one line, has it; several lines, unmarked or marked otherwise not; “! command” has
    /// it however marked, and runs what follows the 「!」.
    func testBlocks() throws {
        for c in try cases().blocks { XCTAssertEqual(Runnable.block(lang: c.lang, c.text), c.run, "\(c)") }
    }

    /// inline code only when written “! command”.
    func testInline() throws {
        for c in try cases().inline { XCTAssertEqual(Runnable.inline(c.text), c.run, "\(c)") }
    }

    /// RN3: the fence's word is kept, and is what decides.
    func testFenceKeepsItsWord() {
        let codes = MD.parse("跑一下：\n\n```bash\nnpm test\n```\n\n```\nnpm test\n```").filter { if case .code = $0 { true } else { false } }  // zh-ok: Chinese UI text
        XCTAssertEqual(codes, [.code("npm test", lang: "bash"), .code("npm test")])
        XCTAssertEqual(Runnable.inline(in: MD.inline("先跑 `! npm test`，再跑 `! npm test` 和 `!important`")), ["npm test"])  // zh-ok: Chinese UI text
    }

    /// RN4: a whole reply. Paragraphs, headings, lists, quotations and tables all offer theirs, and the same
    /// command in two places is offered once, where it first comes.
    func testMessages() throws {
        for c in try cases().messages { XCTAssertEqual(Runnable.commands(in: MD.parse(c.text)), c.run, "\(c)") }
    }
}
