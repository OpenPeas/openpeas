// the first-run state decoded, the devices list as APDM1 shows it
// (removed ones left out, phones and other computers apart, counts), a phone's access words, and
// the app's own core: where its config goes and what it says.

import XCTest
@testable import CouchShip

final class PairingTests: XCTestCase {
    private let setup = #"""
    {"screen":"APD4","setup":{"version":3,"screen":"APD4","claude":{"found":true,"version":"2.1.320"},
     "computerName":"Office MacBook Pro","server":{"url":"https://api.couchship.com","name":"CouchShip \#u{5B98}\#u{65B9}","official":true,
     "loginMethods":["apple","email"],"downloads":{"ios":"https://apps.apple.com/x"},"reachable":true},
     "selfId":"d_pc_1","code":{"payload":"pp1:abc","svg":"<svg/>","expiresAt":"2026-11-16T10:25:00Z"},
     "joined":{"email":"wang@example.com","phoneLabel":"iPhone 15 Pro","others":[{"phone_device_id":"d_p2","phone_label":"Work Android","last_seen_at":"2026-11-16T10:00:00Z","checked":true}]},
     "accountEmail":"wang@example.com","requireApproval":true,"ask":null,"waitingCount":0,
     "devices":[{"id":"d_pc_1","kind":"pc","label":"Office MacBook Pro","status":"active"},
                {"id":"d_p1","kind":"phone","label":"iPhone 15 Pro","status":"active","access":"active","platform":"ios"},
                {"id":"d_p2","kind":"phone","label":"Work Android","status":"active","access":"denied","platform":"android"},
                {"id":"d_p3","kind":"phone","label":"Old phone","status":"revoked"},
                {"id":"d_pc_2","kind":"pc","label":"Home iMac","status":"active"}],
     "offline":false,"accountDisabled":false}}
    """#

    func testDecodesTheFirstRunState() {
        let s = UIState.decode(Data(setup.utf8))
        let p = PairingState(s.setup)
        XCTAssertEqual(s.screen, "APD4")
        XCTAssertEqual(p.claudeVersion, "2.1.320")
        XCTAssertEqual(p.computerName, "Office MacBook Pro")
        XCTAssertEqual(p.serverName, "OpenPeas 官方", "the core still says CouchShip")  // zh-ok: Chinese UI text
        XCTAssertTrue(p.official)
        XCTAssertEqual(p.codePayload, "pp1:abc")
        XCTAssertEqual(p.joinedPhone, "iPhone 15 Pro")
        XCTAssertEqual(p.others.map(\.label), ["Work Android"])
        XCTAssertEqual(p.others.first?.checked, true)
        XCTAssertEqual(p.download("ios"), "https://apps.apple.com/x")
    }

    func testDevicesAsSettingsShowsThem() {
        let p = PairingState(UIState.decode(Data(setup.utf8)).setup)
        XCTAssertEqual(p.phones.map(\.id), ["d_p1", "d_p2"])
        XCTAssertEqual(p.otherPcs.map(\.id), ["d_pc_2"])
        XCTAssertEqual(p.pcCount, 2)
        XCTAssertEqual(p.phones[1].access, "denied")
    }

    func testTheAppsCoreConfig() throws {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent("cs-cfg-\(UUID().uuidString)")
        let cfg = CoreLauncher.config(dataDir: dir, market: URL(fileURLWithPath: "/Applications/CouchShip.app/Contents/Resources/plugin"), label: "我的 Mac")  // zh-ok: Chinese UI text
        let v = try XCTUnwrap(JSONSerialization.jsonObject(with: cfg) as? [String: Any])
        XCTAssertEqual((v["pairing"] as? [String: Any])?["server"] as? String, "https://api.couchship.com")
        XCTAssertEqual(v["label"] as? String, "我的 Mac")  // zh-ok: Chinese UI text
        XCTAssertEqual(v["plugin_market"] as? String, "/Applications/CouchShip.app/Contents/Resources/plugin")
        XCTAssertEqual(v["data_dir"] as? String, dir.path)
        // A development run (COUCHSHIP_DATA_DIR set) never starts the app's core.
        XCTAssertFalse(CoreLauncher.shouldLaunch(env: ["COUCHSHIP_DATA_DIR": "/tmp/x"]))
        XCTAssertTrue(CoreLauncher.shouldLaunch(env: [:]))
        XCTAssertFalse(CoreLauncher.shouldLaunch(env: ["XCTestConfigurationFilePath": "/x"]))
        XCTAssertFalse(CoreLauncher.shouldLaunch(), "running as the test host")
    }

    /// Used on this Mac without a phone, the “Connect phone” entries show; once a
    /// phone is connected (or before anything is chosen) they do not.
    func testUsedWithoutAPhoneShowsTheConnectEntries() {
        let later = UIState.decode(Data(#"{"screen":"mini","setup":{"screen":"local","phoneLater":true}}"#.utf8))
        XCTAssertTrue(PairingState(later.setup).phoneLater)
        XCTAssertEqual(later.screen, "mini", "the app as usual, not the first-run screens")
        let linked = UIState.decode(Data(#"{"screen":"mini","setup":{"screen":"home"}}"#.utf8))
        XCTAssertFalse(PairingState(linked.setup).phoneLater)
    }

    /// The account's last phone removed counts as no phone too (the card said
    /// “Your phone can reach this computer”); devices not read yet does not.
    func testTheLastPhoneRemovedIsNoPhone() {
        func p(_ devices: String, screen: String = "home", later: Bool = false) -> PairingState {
            PairingState(UIState.decode(Data(#"{"screen":"mini","setup":{"screen":"\#(screen)","phoneLater":\#(later),"selfId":"pc","devices":[\#(devices)]}}"#.utf8)).setup)
        }
        let pc = #"{"id":"pc","kind":"pc","status":"active"}"#
        XCTAssertTrue(p(pc).noPhone)
        XCTAssertTrue(p(pc + #",{"id":"a","kind":"phone","status":"revoked"}"#).noPhone)
        XCTAssertFalse(p(pc + #",{"id":"a","kind":"phone","status":"active","access":"active"}"#).noPhone)
        XCTAssertFalse(p("").noPhone, "not read yet")
        XCTAssertTrue(p("", screen: "local", later: true).noPhone)
    }
}
