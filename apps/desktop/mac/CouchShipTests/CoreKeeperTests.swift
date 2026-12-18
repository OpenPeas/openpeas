// After an update the core of the version before is stopped, not joined by a second one, and the main
// window comes back.

import XCTest
@testable import CouchShip

final class CoreKeeperTests: XCTestCase {
    func testOnlyACoreOnOurConfigIsOurs() {
        let cfg = "/Users/Shared/Library/Application Support/CouchShip/config.json"
        func core(_ a: String...) -> Bool { CoreKeeper.isCore(a, config: cfg) }
        XCTAssertTrue(core("/Applications/CouchShip.app/Contents/MacOS/couchship-core", "run", "--config", cfg))
        XCTAssertFalse(core("/Applications/CouchShip.app/Contents/MacOS/couchship-core", "run", "--config", "/tmp/dev/config.json"))
        XCTAssertFalse(core("/Applications/CouchShip.app/Contents/MacOS/couchship-core", "hook"))
        XCTAssertFalse(core("/usr/bin/tail", "run", "--config", cfg))
        XCTAssertFalse(core())
    }

    /// A bundled core on a folder of its own, with nobody at its server.
    private func startCore(_ dir: URL) throws -> Process {
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        let cfg = dir.appendingPathComponent("config.json")
        let v: [String: Any] = ["data_dir": dir.path, "label": "t", "claude": "/usr/bin/false",
                                "pairing": ["server": "http://127.0.0.1:9", "keys": "files", "allow_http": true]]
        try JSONSerialization.data(withJSONObject: v).write(to: cfg)
        let p = Process()
        p.executableURL = Bundle.main.bundleURL.appendingPathComponent("Contents/MacOS/couchship-core")
        p.arguments = ["run", "--config", cfg.path]
        p.standardOutput = FileHandle.nullDevice
        p.standardError = FileHandle.nullDevice
        try p.run()
        return p
    }
    /// Short: a socket's path has at most 104 bytes.
    private func folder() -> URL { URL(fileURLWithPath: "/tmp/ck-\(UUID().uuidString.prefix(8))") }

    private func version(_ sock: String) async throws -> String? {
        for _ in 0..<100 {
            try await Task.sleep(for: .milliseconds(100))
            if let (_, d) = try? await CoreClient.http(socket: sock, method: "GET", path: "/v1/state", headers: [:], body: nil, timeout: 5) {
                return (try? JSONSerialization.jsonObject(with: d) as? [String: Any])?["core_version"] as? String
            }
        }
        return nil
    }

    /// A core nothing reaches any more (a later one took its socket) is found among the running
    /// processes and stopped; one on another folder is left alone.
    func testACoreWithoutItsSocketIsFoundToo() async throws {
        let (da, db) = (folder(), folder())
        defer { for d in [da, db] { try? FileManager.default.removeItem(at: d) } }
        let a = try startCore(da), b = try startCore(db)
        defer { for p in [a, b] where p.isRunning { p.terminate() } }
        let sock = da.path + "/run/ui.sock", cfg = da.path + "/config.json"
        let up = try await version(sock)
        XCTAssertNotNil(up)
        XCTAssertEqual(CoreKeeper.cores(config: cfg), [a.processIdentifier])
        try FileManager.default.removeItem(atPath: sock)
        let found = await CoreKeeper.clear(CoreClient(socketPath: sock, version: "999.0.0"), config: cfg)
        XCTAssertEqual(found, .nothing)
        XCTAssertEqual(CoreKeeper.cores(config: cfg), [])
        XCTAssertTrue(b.isRunning, "a core on another folder goes on")
    }

    /// The update itself, with the bundled core: to an app of another version it answers 409 and is
    /// stopped; to one of its own version it stays, and a second one on the folder leaves by itself.
    func testTheCoreOfAnotherVersionIsStopped() async throws {
        let dir = folder()
        defer { try? FileManager.default.removeItem(at: dir) }
        let core = try startCore(dir)
        defer { if core.isRunning { core.terminate() } }
        let sock = dir.path + "/run/ui.sock", cfg = dir.path + "/config.json"
        let version = try await version(sock)
        let same = CoreClient(socketPath: sock, version: try XCTUnwrap(version, "the core answers"))
        XCTAssertEqual(CoreKeeper.owner(of: sock), core.processIdentifier)
        let kept = await CoreKeeper.clear(same, config: cfg)
        XCTAssertEqual(kept, .ours)
        XCTAssertTrue(core.isRunning, "one of this version stays")

        let second = try startCore(dir)
        for _ in 0..<200 where second.isRunning { try await Task.sleep(for: .milliseconds(100)) }
        XCTAssertFalse(second.isRunning, "a second one leaves")
        if !second.isRunning { XCTAssertEqual(second.terminationStatus, 0, "not a failure: it is not started again") }
        XCTAssertEqual(CoreKeeper.owner(of: sock), core.processIdentifier, "and did not take the socket")

        let newer = await CoreKeeper.clear(CoreClient(socketPath: sock, version: "999.0.0"), config: cfg)
        XCTAssertEqual(newer, .otherVersion)
        XCTAssertEqual(CoreKeeper.cores(config: cfg), [])
        let after = await CoreKeeper.found(same)
        XCTAssertEqual(after, .nothing)
    }

    func testTheWindowComesBackOnceAfterAnUpdate() throws {
        let d = try XCTUnwrap(UserDefaults(suiteName: "keeper.\(UUID().uuidString)"))
        XCTAssertFalse(AppUpdater.takeReopen(d))
        d.set(true, forKey: AppUpdater.reopenKey)
        XCTAssertTrue(AppUpdater.takeReopen(d))
        XCTAssertFalse(AppUpdater.takeReopen(d), "only the start right after the update")
    }
}
