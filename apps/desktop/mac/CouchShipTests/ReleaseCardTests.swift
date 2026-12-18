// The release card: the release card's own fields decode,
// and a task's `released_at`.
import XCTest
@testable import CouchShip

final class ReleaseCardTests: XCTestCase {
    func testReleaseCardFields() {
        let j = #"{"id":"r","kind":"release","task_id":"t2","since":"2026-11-16T10:00:00.000Z","choices":["release"],"project":"shop-web","last_release_at":"2026-11-14T09:00:00.000Z","live_version":"v1.8.2","items":[{"task_id":"t2","name":"首页加载变慢排查","merged_at":"2026-11-16T10:00:00.000Z"},{"task_id":"t9","name":"x"}],"say":"Release shop-web."}"#  // zh-ok: Chinese UI text
        let c = Card.decodeOne(j)!
        XCTAssertEqual(c.project, "shop-web")
        XCTAssertEqual(c.liveVersion, "v1.8.2")
        XCTAssertNotNil(c.lastReleaseAt)
        XCTAssertEqual(c.items?.map(\.taskId), ["t2", "t9"])
        XCTAssertEqual(CardText.title(c, task: nil), L("release.title %@", "shop-web"))
    }
}
