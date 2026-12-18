import BackgroundTasks
import React
import UIKit

// Updates while the app is in the background (JS side is src/background/refresh.ts; when to fetch and for how long is in plan.ts):
// - Just left: ask the system for some background time (beginBackgroundTask); JS stays connected 25 more seconds and then disconnects.
// - A notification arrived (all server notifications carry content-available): the system wakes the app for up to 30 seconds so JS fetches once.
// - Every so often: background refresh (BGAppRefreshTask), at most once every half hour, the time is up to the system; the system does not grant it in Low Power Mode or when the user turned off "Background App Refresh".
// If the app was already killed by the system: start React Native in the background (the same one used for answering cards on the Dynamic Island, AppDelegate.reactRootView), without opening a window.
// After the user swipes the app away in the app switcher, the system no longer wakes it.
final class PPBackgroundCenter {
  static let shared = PPBackgroundCenter()
  static let refreshId = "com.contrarian.couchship.refresh"
  /// The minimum interval, same as PERIOD_MS in plan.ts
  static let period: TimeInterval = 30 * 60
  /// The system gives 30 seconds; at that point, if JS has not finished, wrap up anyway
  static let limit: TimeInterval = 27
  static var startReact: (() -> Void)?

  weak var module: PPBackground?
  private var waiting: [String: (Bool) -> Void] = [:]
  private var pending: [[String: String]] = []
  private var lingering: UIBackgroundTaskIdentifier = .invalid

  /// Must be registered before the app finishes launching (AppDelegate)
  static func install() {
    BGTaskScheduler.shared.register(forTaskWithIdentifier: refreshId, using: .main) { task in
      shared.schedule(true) // schedule the next one
      let id = shared.ask("periodic") { ok in task.setTaskCompleted(success: ok) }
      task.expirationHandler = { DispatchQueue.main.async { shared.finish(id, false) } }
    }
  }

  func schedule(_ on: Bool) {
    BGTaskScheduler.shared.cancel(taskRequestWithIdentifier: Self.refreshId)
    guard on else { return }
    let r = BGAppRefreshTaskRequest(identifier: Self.refreshId)
    r.earliestBeginDate = Date(timeIntervalSinceNow: Self.period)
    try? BGTaskScheduler.shared.submit(r) // fails on the simulator and when the user turned off background refresh: just do not fetch
  }

  /// Let JS fetch once; call on the main thread. then is called only once
  @discardableResult
  func ask(_ kind: String, then: @escaping (Bool) -> Void) -> String {
    let id = UUID().uuidString
    waiting[id] = then
    let body = ["id": id, "kind": kind]
    if let m = module, m.listening {
      m.sendEvent(withName: "refresh", body: body)
    } else {
      pending.append(body)
      Self.startReact?()
    }
    DispatchQueue.main.asyncAfter(deadline: .now() + Self.limit) { self.finish(id, false) }
    return id
  }

  func finish(_ id: String, _ ok: Bool) {
    pending.removeAll { $0["id"] == id }
    waiting.removeValue(forKey: id)?(ok)
  }

  func take() -> [[String: String]] {
    defer { pending = [] }
    return pending
  }

  func beginLinger() {
    endLinger()
    lingering = UIApplication.shared.beginBackgroundTask(withName: "couchship.linger") { [weak self] in self?.endLinger() }
  }

  func endLinger() {
    guard lingering != .invalid else { return }
    let t = lingering
    lingering = .invalid
    UIApplication.shared.endBackgroundTask(t)
  }
}

@objc(PPBackground)
final class PPBackground: RCTEventEmitter {
  private(set) var listening = false

  override static func requiresMainQueueSetup() -> Bool { true }
  override var methodQueue: DispatchQueue! { .main }
  override func supportedEvents() -> [String]! { ["refresh"] }
  override func startObserving() {
    listening = true
    PPBackgroundCenter.shared.module = self
  }
  override func stopObserving() { listening = false }

  /// Left the app. on: only schedule the "every so often" fetch when signed in and connected to the computer
  @objc(leave:resolver:rejecter:)
  func leave(_ on: Bool, resolver resolve: RCTPromiseResolveBlock, rejecter reject: RCTPromiseRejectBlock) {
    PPBackgroundCenter.shared.schedule(on)
    PPBackgroundCenter.shared.beginLinger()
    resolve(nil)
  }

  @objc func left() { PPBackgroundCenter.shared.endLinger() }

  @objc(done:)
  func done(_ id: String) { PPBackgroundCenter.shared.finish(id, true) }

  @objc(takePending:rejecter:)
  func takePending(_ resolve: RCTPromiseResolveBlock, rejecter reject: RCTPromiseRejectBlock) {
    resolve(PPBackgroundCenter.shared.take())
  }
}
