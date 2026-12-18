// The state in parts (StateDelta.swift): what came is laid over what the
// Mac has; a task that changed replaces its old self, the order when it came decides the list.
import XCTest
@testable import CouchShip

final class StateDeltaTests: XCTestCase {
    private func state(_ json: String) -> UIState { UIState.decode(Data(json.utf8)) }
    private func task(_ id: String, _ name: String) -> String {
        #"{"id":"\#(id)","name":"\#(name)","project":"p","stage":"doing","busy":false,"window":"open","tier":"ask","last_activity":"2026-11-30T10:00:00.000Z"}"#
    }

    func testFullStateIsTakenWhole() throws {
        let data = Data(#"{"version":3,"boot":7,"full":true,"badge":2,"mini":{"cards":[],"tasks":[\#(task("t1", "one"))]}}"#.utf8)
        let (s, boot) = try XCTUnwrap(StateDelta.take(data, over: UIState()))
        XCTAssertEqual(boot, 7)
        XCTAssertEqual(s.version, 3)
        XCTAssertEqual(s.badge, 2)
        XCTAssertEqual(s.mini.tasks.map(\.id), ["t1"])
    }

    func testOnlyWhatCameChanges() throws {
        let old = state(#"{"version":3,"badge":2,"settings":{"daily":true},"mini":{"tasks":[\#(task("t1", "one")),\#(task("t2", "two"))]}}"#)
        // t2 renamed; nothing else came.
        let data = Data(#"{"version":4,"boot":7,"full":false,"mini_tasks":{"put":[\#(task("t2", "two again"))]}}"#.utf8)
        let (s, _) = try XCTUnwrap(StateDelta.take(data, over: old))
        XCTAssertEqual(s.version, 4)
        XCTAssertEqual(s.badge, 2, "not sent, kept")
        XCTAssertEqual(s.settings["daily"].bool, true, "not sent, kept")
        XCTAssertEqual(s.mini.tasks.map(\.name), ["one", "two again"])
    }

    func testOrderDecidesTheListAndLeavesGoneTasksOut() throws {
        let old = state(#"{"version":3,"mini":{"tasks":[\#(task("t1", "one")),\#(task("t2", "two"))]}}"#)
        let data = Data(#"{"version":5,"boot":7,"full":false,"badge":0,"mini_tasks":{"put":[\#(task("t3", "three"))],"order":["t3","t1"]}}"#.utf8)
        let (s, _) = try XCTUnwrap(StateDelta.take(data, over: old))
        XCTAssertEqual(s.mini.tasks.map(\.id), ["t3", "t1"])
        XCTAssertEqual(s.badge, 0)
    }

    func testDailyMayComeAsNull() throws {
        let old = state(#"{"version":3,"mini":{"daily":{"pending":2}}}"#)
        XCTAssertEqual(old.mini.daily?.pending, 2)
        let (s, _) = try XCTUnwrap(StateDelta.take(Data(#"{"version":4,"boot":7,"full":false,"mini_daily":null}"#.utf8), over: old))
        XCTAssertNil(s.mini.daily)
    }

    /// The app's memory now (what Activity Monitor shows as Memory).
    private func footprintMB() -> Double {
        var info = task_vm_info_data_t()
        var count = mach_msg_type_number_t(MemoryLayout<task_vm_info_data_t>.size / MemoryLayout<natural_t>.size)
        let r = withUnsafeMutablePointer(to: &info) {
            $0.withMemoryRebound(to: integer_t.self, capacity: Int(count)) {
                task_info(mach_task_self_, task_flavor_t(TASK_VM_INFO), $0, &count)
            }
        }
        return r == KERN_SUCCESS ? Double(info.phys_footprint) / 1_048_576 : 0
    }

    /// With 460 tasks, a change of one task is taken quickly and the
    /// memory does not climb with every change (ceilings, so a change that makes it slow or fat
    /// fails here).
    func testManyChangesStayQuickAndSmall() throws {
        let tasks = (0..<460).map { task("t\($0)", "任务 \($0)") }.joined(separator: ",")  // zh-ok: Chinese UI text
        let full = Data(#"{"version":1,"boot":7,"full":true,"mini":{"cards":[],"tasks":[\#(tasks)]}}"#.utf8)
        var t0 = Date()
        var (s, _) = try XCTUnwrap(StateDelta.take(full, over: UIState()))
        let fullMs = Date().timeIntervalSince(t0) * 1000
        XCTAssertEqual(s.mini.tasks.count, 460)
        let before = footprintMB()
        t0 = Date()
        for i in 0..<200 {
            let d = Data(#"{"version":\#(i + 2),"boot":7,"full":false,"mini_tasks":{"put":[\#(task("t\(i % 460)", "改了 \(i)"))]}}"#.utf8)  // zh-ok: Chinese UI text
            s = try XCTUnwrap(StateDelta.take(d, over: s)).0
        }
        let eachMs = Date().timeIntervalSince(t0) * 1000 / 200
        let grew = footprintMB() - before
        print("460 tasks: whole \(Int(fullMs)) ms; a one-task change \(String(format: "%.2f", eachMs)) ms; memory +\(Int(grew)) MB after 200 changes")
        XCTAssertEqual(s.mini.tasks.count, 460)
        XCTAssertEqual(s.mini.tasks[199].name, "改了 199")  // zh-ok: Chinese UI text
        XCTAssertLessThan(eachMs, 20, "a one-task change took \(eachMs) ms")
        XCTAssertLessThan(grew, 40, "memory grew \(grew) MB over 200 changes")
    }
}
