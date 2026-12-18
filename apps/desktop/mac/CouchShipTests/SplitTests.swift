// Tasks split off from other tasks: each column still has one card per task;
// the split-off one says “Split off from “…””, and the “···” of the parent lists the ones split off.

import XCTest
@testable import CouchShip

private func task(_ id: String, name: String? = nil, parent: String? = nil, last: String = "2026-12-05T01:00:00.000Z",
                  hidden: Bool = false, busy: Bool = false, window: String = "open") -> TaskItem {
    let p = parent.map { #","parent":"\#($0)""# } ?? ""
    return TaskItem.decodeOne(#"{"id":"\#(id)","name":"\#(name ?? id)","project":"p","stage":"doing","busy":\#(busy),"window":"\#(window)","tier":"ask","last_activity":"\#(last)","last_turn_at":"\#(last)","hidden":\#(hidden)\#(p)}"#)!
}

final class SplitTests: XCTestCase {
    func testReadsWhereItWasSplitOffFrom() {
        XCTAssertEqual(task("kid", parent: "top").parent, "top")
        XCTAssertNil(task("top").parent)
        XCTAssertNil(task("x", parent: "").parent, "empty is none")
    }

    func testNamesTheOneItCameFromWhileThatIsHere() {
        let tasks = [task("top", name: "多模拟器开发 iOS 应用"), task("kid", parent: "top"), task("lost", parent: "gone")]  // zh-ok: Chinese UI text
        XCTAssertEqual(Split.from(tasks[1], in: tasks), "多模拟器开发 iOS 应用")  // zh-ok: Chinese UI text
        XCTAssertNil(Split.from(tasks[0], in: tasks), "not split off")
        XCTAssertNil(Split.from(tasks[2], in: tasks), "the one it came from is not here any more: no line")
        XCTAssertEqual(L("task.from %@", "多模拟器开发 iOS 应用"), "从「多模拟器开发 iOS 应用」分出来的")  // zh-ok: Chinese UI text
    }

    func testListsTheOnesSplitOffNewestFirstTheIgnoredToo() {
        let tasks = [
            task("top"),
            task("a", parent: "top", last: "2026-12-05T01:00:00.000Z"),
            task("b", parent: "top", last: "2026-12-05T03:00:00.000Z"),
            task("c", parent: "top", last: "2026-12-05T02:00:00.000Z", hidden: true),
            task("d", parent: "other"),
        ]
        XCTAssertEqual(Split.off("top", in: tasks).map(\.id), ["b", "c", "a"])
        XCTAssertEqual(Split.off("a", in: tasks).map(\.id), [])
        XCTAssertEqual(L("task.splitOff %lld", 2), "从这里分出去的 2 件")  // zh-ok: Chinese UI text
    }

    /// The one split off from shows “N split off”, how many at work in three ways; the
    /// line “Split off from “X”” splits around the name so the name alone is bold.
    func testCountsTheOnesSplitOffAndHowManyWork() {
        let tasks = [
            task("top"),
            task("a", parent: "top", busy: true),
            task("b", parent: "top", busy: true),
            task("c", parent: "top", busy: true, window: "stopped"),
            task("d", parent: "other"),
        ]
        XCTAssertEqual(Split.kids("top", in: tasks)?.n, 3)
        XCTAssertEqual(Split.kids("top", in: tasks)?.running, 2, "a stopped window is not at work")
        XCTAssertNil(Split.kids("a", in: tasks), "none split off: no line")
        XCTAssertEqual(L("task.kidsAll %lld", 2), "分出 2 件，全部运行中")  // zh-ok: Chinese UI text
        XCTAssertEqual(L("task.kidsSome %lld %lld", 3, 2), "分出 3 件，2 件运行中")  // zh-ok: Chinese UI text
        let (b, a) = Split.around()
        XCTAssertEqual(b, "从「")  // zh-ok: Chinese UI text
        XCTAssertEqual(a, "」分出来的")  // zh-ok: Chinese UI text
    }
}
