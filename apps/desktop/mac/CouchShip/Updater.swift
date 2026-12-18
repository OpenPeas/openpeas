// Automatic updates: Sparkle 2
// checks the feed, downloads and checks the EdDSA signature, replaces the app and relaunches it.
// Sparkle's own windows are not used: a user driver turns each step into `UpdateState`, which the
// update cards draw (UpdateAsk, UpdateNew, Updating, UpdateFail). Before the app is replaced the
// core is told (`prepareUpdate`); it runs on until the new version replaces it (CoreKeeper). The bundled plugin comes along, and open windows on the old one
// reload it once idle (the core's hello says `newer_plugin`).

import AppKit
import Sparkle

@MainActor
final class AppUpdater: NSObject, SPUUserDriver, SPUUpdaterDelegate {
    static let askedKey = "couchship.update.asked"
    /// Set when Sparkle is about to open the new version: it starts with the main window.
    nonisolated static let reopenKey = "couchship.update.reopen"
    let state: UpdateState
    let store: StateStore
    private(set) var updater: SPUUpdater!
    private var foundReply: ((SPUUserUpdateChoice) -> Void)?
    private var readyReply: ((SPUUserUpdateChoice) -> Void)?
    /// The person asked (menu, card): show "no update" and errors; a background check stays quiet.
    private var userAsked = false
    /// The download's size and how much came, for the "Updating…" card's bar.
    private var expected: UInt64 = 0
    private var received: UInt64 = 0

    init(state: UpdateState, store: StateStore) {
        self.state = state
        self.store = store
        super.init()
        updater = SPUUpdater(hostBundle: .main, applicationBundle: .main, userDriver: self, delegate: self)
        state.onCheck = { [weak self] in self?.check() }
        // Settings › about "Check now".
        Updater.check = { [weak self] in self?.check() }
        state.onAuto = { [weak self] on in
            UserDefaults.standard.set(true, forKey: Self.askedKey)
            let s = Self.settings(autoUpdate: on)
            self?.updater.automaticallyChecksForUpdates = s.checks
            self?.updater.automaticallyDownloadsUpdates = s.downloads
            self?.state.auto = s.downloads
        }
        state.onInstall = { [weak self] in self?.install() }
        state.onLater = { [weak self] in
            self?.foundReply?(.dismiss)
            self?.foundReply = nil
        }
    }

    /// What Sparkle is told. Checking stays on either way (the privacy policy: at launch and about
    /// once a day, Info.plist SUScheduledCheckInterval); "Update automatically from now on?" decides only whether a new
    /// version is downloaded by itself, otherwise the "New version" card asks.
    nonisolated struct Settings: Equatable, Sendable { let checks: Bool; let downloads: Bool }
    nonisolated static func settings(autoUpdate: Bool) -> Settings { Settings(checks: true, downloads: autoUpdate) }

    func start() {
        do { try updater.start() } catch { NSLog("CouchShip updater: \(error)"); return }
        // A real install checks: on again if an older build's answer turned it off (downloading
        // stays as chosen). Development and test runs (their own data folder, the test host) only
        // check when asked.
        let real = CoreLauncher.shouldLaunch()
        updater.automaticallyChecksForUpdates = real
        // Settings › about shows the choice and when the last check ran.
        state.auto = updater.automaticallyDownloadsUpdates
        state.lastCheck = updater.lastUpdateCheckDate
        // One quiet check at launch; Sparkle then checks every 24 h.
        if real, updater.canCheckForUpdates { updater.checkForUpdatesInBackground() }
    }

    /// The first time the main window opens after pairing (UpdateAsk).
    func askOnce() {
        guard !UserDefaults.standard.bool(forKey: Self.askedKey), state.phase == .none else { return }
        state.phase = .ask
    }

    func check() {
        userAsked = true
        if updater.canCheckForUpdates { updater.checkForUpdates() }
    }

    private func install() {
        store.act(["type": "prepareUpdate"])
        state.phase = .updating
        if let r = foundReply { foundReply = nil; r(.install) }
        if let r = readyReply { readyReply = nil; r(.install) }
    }

    // MARK: SPUUpdaterDelegate

    /// A test feed can be set with `defaults write com.couchship.mac CouchShipFeedURL <url>`; otherwise Info.plist's SUFeedURL.
    nonisolated func feedURLString(for updater: SPUUpdater) -> String? {
        UserDefaults.standard.string(forKey: "CouchShipFeedURL")
    }

    nonisolated func updaterWillRelaunchApplication(_ updater: SPUUpdater) {
        UserDefaults.standard.set(true, forKey: Self.reopenKey)
    }

    /// Whether an update opened this run; asked once.
    nonisolated static func takeReopen(_ d: UserDefaults = .standard) -> Bool {
        defer { d.removeObject(forKey: reopenKey) }
        return d.bool(forKey: reopenKey)
    }

    // MARK: SPUUserDriver

    func show(_ request: SPUUpdatePermissionRequest, reply: @escaping (SUUpdatePermissionResponse) -> Void) {
        // We ask ourselves (askOnce); Sparkle's question is answered with what was chosen.
        reply(SUUpdatePermissionResponse(automaticUpdateChecks: updater.automaticallyChecksForUpdates, sendSystemProfile: false))
    }

    func showUserInitiatedUpdateCheck(cancellation: @escaping () -> Void) {}

    func showUpdateFound(with appcastItem: SUAppcastItem, state s: SPUUserUpdateState, reply: @escaping (SPUUserUpdateChoice) -> Void) {
        foundReply = reply
        state.newer = appcastItem.displayVersionString
        state.lastCheck = Date()
        state.phase = .available(appcastItem.displayVersionString)
    }

    func showUpdateReleaseNotes(with downloadData: SPUDownloadData) {}
    func showUpdateReleaseNotesFailedToDownloadWithError(_ error: any Error) {}

    func showUpdateNotFoundWithError(_ error: any Error, acknowledgement: @escaping () -> Void) {
        Updater.lastResult = L("update.latest %@", state.current)
        state.newer = nil
        state.lastCheck = Date()
        acknowledgement()
        userAsked = false
    }

    func showUpdaterError(_ error: any Error, acknowledgement: @escaping () -> Void) {
        NSLog("CouchShip updater error: \(error)")
        if userAsked || state.phase == .updating { state.phase = .failed }
        userAsked = false
        acknowledgement()
    }

    func showDownloadInitiated(cancellation: @escaping () -> Void) {
        expected = 0
        received = 0
        state.progress = nil
        state.phase = .updating
    }
    func showDownloadDidReceiveExpectedContentLength(_ expectedContentLength: UInt64) {
        expected = expectedContentLength
        received = 0
        state.progress = expected > 0 ? 0 : nil
    }
    func showDownloadDidReceiveData(ofLength length: UInt64) {
        received += length
        if expected > 0 { state.progress = min(1, Double(received) / Double(expected)) }
    }
    func showDownloadDidStartExtractingUpdate() {}
    func showExtractionReceivedProgress(_ progress: Double) {}

    func showReady(toInstallAndRelaunch reply: @escaping (SPUUserUpdateChoice) -> Void) {
        // The person already said "update now" on the card: go on.
        if state.phase == .updating {
            store.act(["type": "prepareUpdate"])
            reply(.install)
        } else {
            readyReply = reply
        }
    }

    func showInstallingUpdate(withApplicationTerminated applicationTerminated: Bool, retryTerminatingApplication: @escaping () -> Void) {
        state.phase = .updating
    }

    func showUpdateInstalledAndRelaunched(_ relaunched: Bool, acknowledgement: @escaping () -> Void) {
        state.phase = .none
        state.newer = nil
        state.progress = nil
        acknowledgement()
    }

    func showUpdateInFocus() {}

    func dismissUpdateInstallation() {
        if state.phase == .updating { return }
        if case .available = state.phase { state.phase = .none }
    }
}
