// The updater's answer to a failed
// update — Sparkle reports a package whose signature does not check and a download cut off through
// the same user-driver call, showUpdaterError; while updating that is the “The update didn’t work” card and the
// version in use stays the old one. Sparkle's own signature check is not
// covered here: a real bad package needs the signed build.

import XCTest
@testable import CouchShip

final class LaunchR2ModelTests: XCTestCase {
    @MainActor
    private func updater() -> (AppUpdater, UpdateState) {
        let state = UpdateState()
        let u = AppUpdater(state: state, store: StateStore(client: CoreClient(socketPath: "/tmp/none", version: "0")))
        return (u, state)
    }

    /// Sparkle's error domain and codes (SUErrors.h): a signature that does not check, a download
    /// that failed.
    private static let signatureError = NSError(domain: "SUSparkleErrorDomain", code: 3001,
                                                userInfo: [NSLocalizedDescriptionKey: "The update is improperly signed."])
    private static let downloadError = NSError(domain: "SUSparkleErrorDomain", code: 2001,
                                               userInfo: [NSLocalizedDescriptionKey: "An error occurred while downloading the update.",
                                                          NSUnderlyingErrorKey: NSError(domain: NSURLErrorDomain, code: NSURLErrorNotConnectedToInternet)])

    // “Update now”, then the package's signature does not check → “The update didn’t work”, still the old
    // version, which goes on working.
    @MainActor
    func testL_MAC_525_BadSignatureWhileUpdatingShowsFailedAndKeepsTheOldVersion() {
        let (u, state) = updater()
        let before = state.current
        state.phase = .available("9.9.9")
        state.onInstall()
        XCTAssertEqual(state.phase, .updating)
        var acked = false
        u.showUpdaterError(Self.signatureError) { acked = true }
        XCTAssertEqual(state.phase, .failed, "the fail card, not a silent stop")
        XCTAssertTrue(acked, "Sparkle is told, so it does not install")
        XCTAssertEqual(state.current, before, "still the version in use")
        XCTAssertEqual(state.current, CoreClient.appVersion)
        XCTAssertTrue(L("update.failBody %@", state.current).contains(state.current), "the card names the version still in use")
    }

    // the network drops while downloading → “The update didn’t work”, the old version goes on.
    @MainActor
    func testL_MAC_526_NetworkDownWhileUpdatingShowsFailed() {
        let (u, state) = updater()
        state.phase = .available("9.9.9")
        state.onInstall()
        u.showDownloadInitiated {}
        XCTAssertEqual(state.phase, .updating)
        u.showUpdaterError(Self.downloadError) {}
        XCTAssertEqual(state.phase, .failed)
        XCTAssertEqual(state.current, CoreClient.appVersion)
        // The failed card's close keeps the app as it was (only updating cannot be closed).
        state.dismiss()
        XCTAssertEqual(state.phase, .none)
    }

    // Sparkle giving up on the installation after the failure does not bring back
    // “Updating” nor hide the failure.
    @MainActor
    func testL_MAC_526_DismissAfterFailureKeepsTheFailCard() {
        let (u, state) = updater()
        state.phase = .updating
        u.showUpdaterError(Self.downloadError) {}
        u.dismissUpdateInstallation()
        XCTAssertEqual(state.phase, .failed)
    }
}
