// Settings › General › Language (General): the six named in their own
// language, a system language matched to one of them (English when none fits), and picking writes
// the app's own AppleLanguages and “Follow this Mac” takes it away again.

import XCTest
@testable import CouchShip

final class LanguageTests: XCTestCase {
    func testTheSixInTheirOwnNames() {
        XCTAssertEqual(AppLanguage.codes, ["en", "zh-Hans", "ja", "ko", "fr", "es"])
        XCTAssertEqual(AppLanguage.all.map(\.name), ["English", "简体中文", "日本語", "한국어", "Français", "Español"])  // zh-ok: Chinese UI text
        // Every one has its own words in the app.
        for code in AppLanguage.codes { XCTAssertNotNil(Bundle.main.path(forResource: code, ofType: "lproj"), code) }
    }

    func testMatchesTheSystemLanguage() {
        XCTAssertEqual(AppLanguage.match(["zh-Hans-CN"]), "zh-Hans")
        XCTAssertEqual(AppLanguage.match(["fr-CA"]), "fr")
        XCTAssertEqual(AppLanguage.match(["es-419"]), "es")
        XCTAssertEqual(AppLanguage.match(["de-DE"]), "en")
        XCTAssertEqual(AppLanguage.match(["de-DE", "ja-JP"]), "ja")
    }

    func testPickingWritesTheAppsOwnLanguageAndFollowingTakesItAway() {
        let key = "AppleLanguages"
        let domain = Bundle.main.bundleIdentifier!
        let before = UserDefaults.standard.persistentDomain(forName: domain)?[key]
        defer {
            if let before { UserDefaults.standard.set(before, forKey: key) } else { UserDefaults.standard.removeObject(forKey: key) }
        }
        AppLanguage.pick("ja")
        XCTAssertEqual(AppLanguage.picked, "ja")
        XCTAssertEqual(AppLanguage.next(AppLanguage.picked), "ja")
        AppLanguage.pick(nil)
        XCTAssertNil(AppLanguage.picked)
        XCTAssertEqual(AppLanguage.next(nil), AppLanguage.system)
    }
}
