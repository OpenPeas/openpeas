// Claude Code is started so that it answers for itself (Apart/main.c): macOS then asks about the
// folders it reads in its name, not in CouchShip's. The core's half is crates/core/src/apart.rs.

import XCTest
@testable import CouchShip

final class ApartTests: XCTestCase {
    func testStartedThroughTheHelper() {
        let with = Lookup.apart("/x/claude", ["agents", "--json"], helper: "/h/couchship-apart")
        XCTAssertEqual(with.path, "/h/couchship-apart")
        XCTAssertEqual(with.args, ["/x/claude", "agents", "--json"])
        let without = Lookup.apart("/x/claude", ["agents"], helper: nil)
        XCTAssertEqual(without.path, "/x/claude")
        XCTAssertEqual(without.args, ["agents"])
    }

    /// Nothing in the app starts `claude` on its own: `agents --json`, asked every few seconds, was left
    /// out and went on counting as CouchShip (2026-12-13).
    func testNothingStartsClaudeAsCouchShip() throws {
        let direct = try NSRegularExpression(pattern: #"(\brun\(|executable: |fileURLWithPath: )\s*(Lookup\.)?claude\b"#)
        func starts(_ s: String) -> Bool { direct.firstMatch(in: s, range: NSRange(s.startIndex..., in: s)) != nil }
        XCTAssertTrue(starts(#"let r = run(claude, ["agents", "--json"])"#), "the one that was missed")
        XCTAssertTrue(starts("v.startProcess(executable: Lookup.claude, args: args)"))

        let dir = LaunchRepo.root.appendingPathComponent("apps/desktop/mac/CouchShip")
        let files = try FileManager.default.contentsOfDirectory(at: dir, includingPropertiesForKeys: nil).filter { $0.pathExtension == "swift" }
        XCTAssertGreaterThan(files.count, 20, "the app's sources are read")
        for f in files {
            for (i, line) in try String(contentsOf: f, encoding: .utf8).components(separatedBy: "\n").enumerated() where starts(line) {
                XCTFail("\(f.lastPathComponent):\(i + 1) starts claude as CouchShip; use Lookup.runClaude or Lookup.apart")
            }
        }
    }
}
