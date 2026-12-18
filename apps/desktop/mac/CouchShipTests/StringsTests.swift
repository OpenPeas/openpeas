// Counts read right in every language: "1 task", not "1 tasks".

import XCTest
@testable import CouchShip

final class StringsTests: XCTestCase {
    private func lang(_ code: String) throws -> Bundle {
        let path = try XCTUnwrap(Bundle.main.path(forResource: code, ofType: "lproj"), "\(code).lproj in the app")
        return try XCTUnwrap(Bundle(path: path))
    }

    func testEnglishSingularAndPlural() throws {
        let en = try lang("en")
        XCTAssertEqual(Lin(en, "en", "tasks.uncommitted %lld", Int64(1)), "1 file changed")
        XCTAssertEqual(Lin(en, "en", "tasks.uncommitted %lld", Int64(3)), "3 files changed")
        XCTAssertEqual(Lin(en, "en", "merge.files %lld %@", Int64(3), "a.md、b.md"), "Files changed (3): a.md、b.md")
        XCTAssertEqual(Lin(en, "en", "usage.helpers %lld", Int64(1)), "1 helper")
    }

    func testFrenchZeroIsSingular() throws {
        let fr = try lang("fr")
        XCTAssertEqual(Lin(fr, "fr", "set.days %lld", Int64(0)), "0 jour")
        XCTAssertEqual(Lin(fr, "fr", "set.days %lld", Int64(2)), "2 jours")
    }

    func testChineseUnchanged() throws {
        let zh = try lang("zh-Hans")
        XCTAssertEqual(Lin(zh, "zh-Hans", "tasks.uncommitted %lld", Int64(1)), "改了 1 个文件")  // zh-ok: Chinese UI text
    }
}
