// when to offer the move into Applications, and the updater's states as the cards show them.

import XCTest
@testable import CouchShip

final class ReleaseTests: XCTestCase {
    func testMoveToApplicationsOnlyFromElsewhere() {
        let env: [String: String] = [:]
        XCTAssertTrue(MoveToApplications.shouldOffer(path: "/private/tmp/dl/CouchShip.app", env: env))
        // Run from the mounted disk image (its volume is named CouchShip).
        XCTAssertTrue(MoveToApplications.shouldOffer(path: NSString.path(withComponents: ["/", "Volumes", "CouchShip", "CouchShip.app"]), env: env))
        XCTAssertFalse(MoveToApplications.shouldOffer(path: "/Applications/CouchShip.app", env: env))
        XCTAssertFalse(MoveToApplications.shouldOffer(path: "/private/tmp/h/Applications/CouchShip.app", env: env))
        XCTAssertFalse(MoveToApplications.shouldOffer(path: "/private/tmp/h/Library/Developer/X/Build/Products/Debug/CouchShip.app", env: env))
        XCTAssertFalse(MoveToApplications.shouldOffer(path: "/private/tmp/dl/CouchShip.app", env: ["COUCHSHIP_DATA_DIR": "/tmp/x"]))
        // Said no for this place: not asked again there.
        XCTAssertFalse(MoveToApplications.shouldOffer(path: "/private/tmp/dl/CouchShip.app", env: env, declined: "/private/tmp/dl/CouchShip.app"))
    }

    @MainActor
    func testAskOnceOnly() {
        UserDefaults.standard.removeObject(forKey: AppUpdater.askedKey)
        let state = UpdateState()
        let u = AppUpdater(state: state, store: StateStore(client: CoreClient(socketPath: "/tmp/none", version: "0")))
        u.askOnce()
        XCTAssertEqual(state.phase, .ask)
        state.onAuto(false)
        state.dismiss()
        u.askOnce()
        XCTAssertEqual(state.phase, .none, "asked already")
        UserDefaults.standard.removeObject(forKey: AppUpdater.askedKey)
    }
}
