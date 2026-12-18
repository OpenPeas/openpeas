// The shell's state decoding against the real core's state
// (docs/protocol/samples/ui/state.json, kept in shape by crates/core/tests/ui_socket.rs), and the
// client against the fake core (crates/core/src/bin/couchship-fake-core.rs): long poll, a newer
// state when the file changes, 409 on another version, actions handed over.

import XCTest
@testable import CouchShip

/// The fixtures the build copied into this test bundle (project.yml): the real core's state sample
/// (docs/protocol/samples/ui/state.json) and the fake core.
private func fixture(_ name: String) -> URL {
    Bundle(for: CoreStateTests.self).resourceURL!.appendingPathComponent(name)
}

final class CoreStateTests: XCTestCase {
    func testDecodesTheRealCoresState() throws {
        let data = try Data(contentsOf: fixture("state.json"))
        let v = try XCTUnwrap(try JSONSerialization.jsonObject(with: data) as? [String: Any])
        let s = CoreState(v)
        XCTAssertEqual(s.version, 7)
        XCTAssertEqual(s.screen, "mini")
        XCTAssertEqual(s.badge, 1)
        XCTAssertEqual(s.cards, 1)
        XCTAssertEqual(s.tasks, 1)
        XCTAssertEqual(s.coreVersion, "0.0.0")
        XCTAssertEqual(s.badgeText, "1")
    }

    func testMissingAndUnknownFieldsNeverFail() {
        let s = CoreState(["something_new": [1, 2, 3], "badge": "not a number"])
        XCTAssertEqual(s.version, 0)
        XCTAssertEqual(s.badge, 0)
        XCTAssertNil(s.badgeText, "no number at 0")
        XCTAssertEqual(CoreState(["badge": 120]).badgeText, "99+")
    }

    func testParsesPlainAndChunkedAnswers() throws {
        let plain = Data("HTTP/1.1 200 OK\r\ncontent-type: application/json\r\ncontent-length: 2\r\n\r\n{}".utf8)
        XCTAssertEqual(try CoreClient.parse(plain).0, 200)
        let chunked = Data("HTTP/1.1 409 Conflict\r\ntransfer-encoding: chunked\r\n\r\n5\r\n{\"a\":\r\n2\r\n1}\r\n0\r\n\r\n".utf8)
        let (status, body) = try CoreClient.parse(chunked)
        XCTAssertEqual(status, 409)
        XCTAssertEqual(String(decoding: body, as: UTF8.self), "{\"a\":1}")
    }

    func testTheSocketFollowsTheDataFolder() {
        XCTAssertEqual(CoreClient.defaultSocket(env: ["HOME": "/u/me"]), "/u/me/Library/Application Support/CouchShip/run/ui.sock")
        XCTAssertEqual(CoreClient.defaultSocket(env: ["HOME": "/u/me", "COUCHSHIP_DATA_DIR": "/tmp/pp"]), "/tmp/pp/run/ui.sock")
    }
}

/// The fake core in a temporary folder.
private final class FakeCore {
    let dir: URL
    let socket: String
    let stateFile: URL
    let actions: URL
    private let process = Process()

    init(version: String = "0.0.0") throws {
        let bin = fixture("couchship-fake-core")
        guard FileManager.default.isExecutableFile(atPath: bin.path) else {
            // Not a skip: a missing fake core would silently pass four tests.
            XCTFail("the fake core is missing at \(bin.path); build it: cargo build -p pocketpane-core")
            throw CocoaError(.fileNoSuchFile)
        }
        dir = URL(fileURLWithPath: NSTemporaryDirectory()).appendingPathComponent("ppfake-\(UUID().uuidString.prefix(8))")
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        socket = dir.appendingPathComponent("run/ui.sock").path
        stateFile = dir.appendingPathComponent("state.json")
        actions = dir.appendingPathComponent("actions.jsonl")
        try #"{"screen":"mini","badge":2,"mini":{"cards":[{},{}],"tasks":[]}}"#.write(to: stateFile, atomically: true, encoding: .utf8)
        process.executableURL = bin
        process.arguments = ["--socket", socket, "--state", stateFile.path, "--actions", actions.path, "--version", version]
        try process.run()
        for _ in 0..<100 where !FileManager.default.fileExists(atPath: socket) { Thread.sleep(forTimeInterval: 0.1) }
    }

    deinit {
        process.terminate()
        try? FileManager.default.removeItem(at: dir)
    }
}

final class CoreClientTests: XCTestCase {
    func testStateLongPollAndActions() async throws {
        let fake = try FakeCore()
        let c = CoreClient(socketPath: fake.socket, version: "0.0.0")
        let first = CoreState(try await c.state())
        XCTAssertEqual(first.badge, 2)
        XCTAssertEqual(first.cards, 2)
        // Nothing changes: the long poll comes back after `wait` with the same version.
        let t0 = Date()
        let same = CoreState(try await c.state(since: first.version, wait: 1))
        XCTAssertEqual(same.version, first.version)
        XCTAssertGreaterThanOrEqual(Date().timeIntervalSince(t0), 0.9)
        // The state changes while a long poll waits: it comes back at once, newer.
        async let waiting = c.state(since: first.version, wait: 10)
        try await Task.sleep(for: .milliseconds(400))
        try #"{"screen":"mini","badge":0,"mini":{"cards":[],"tasks":[{}]}}"#.write(to: fake.stateFile, atomically: true, encoding: .utf8)
        let t1 = Date()
        let next = CoreState(try await waiting)
        XCTAssertLessThan(Date().timeIntervalSince(t1), 3)
        XCTAssertGreaterThan(next.version, first.version)
        XCTAssertEqual(next.badge, 0)
        XCTAssertNil(next.badgeText)
        // An action is handed over as it is.
        let r = try await c.action(json: Data(#"{"type":"openMain","page":"decide"}"#.utf8))
        XCTAssertEqual(r["ok"] as? Bool, true)
        let logged = try String(contentsOf: fake.actions, encoding: .utf8)
        XCTAssertTrue(logged.contains(#""page":"decide""#), logged)
    }

    func testAnotherVersionIs409() async throws {
        let fake = try FakeCore(version: "9.9.9")
        let c = CoreClient(socketPath: fake.socket, version: "0.0.0")
        do {
            _ = try await c.state()
            XCTFail("expected 409")
        } catch let e as CoreError {
            XCTAssertEqual(e, .versionMismatch)
        }
    }

    func testNoCore() async {
        let c = CoreClient(socketPath: "/tmp/no-such-\(UUID().uuidString.prefix(6)).sock", version: "0.0.0")
        do {
            _ = try await c.state()
            XCTFail("expected unreachable")
        } catch let e as CoreError {
            if case .unreachable = e {} else { XCTFail("\(e)") }
        } catch { XCTFail("\(error)") }
    }

    @MainActor
    func testTheStoreFollowsTheCore() async throws {
        let fake = try FakeCore()
        let store = StateStore(client: CoreClient(socketPath: fake.socket, version: "0.0.0"))
        store.start()
        defer { store.stop() }
        for _ in 0..<50 { if case .up = store.link { break }; try await Task.sleep(for: .milliseconds(100)) }
        guard case .up(let s) = store.link else { return XCTFail("\(store.link)") }
        XCTAssertEqual(s.badge, 2)
        try #"{"badge":5}"#.write(to: fake.stateFile, atomically: true, encoding: .utf8)
        for _ in 0..<30 { if case .up(let x) = store.link, x.badge == 5 { break }; try await Task.sleep(for: .milliseconds(100)) }
        guard case .up(let s2) = store.link else { return XCTFail() }
        XCTAssertEqual(s2.badge, 5, "the long poll brought the new state")
    }

    @MainActor
    func testTheStoreShowsUpdatingOnAnotherVersion() async throws {
        let fake = try FakeCore(version: "9.9.9")
        let store = StateStore(client: CoreClient(socketPath: fake.socket, version: "0.0.0"))
        store.start()
        defer { store.stop() }
        for _ in 0..<30 { if store.link == .updating { break }; try await Task.sleep(for: .milliseconds(100)) }
        XCTAssertEqual(store.link, .updating)
    }
}
