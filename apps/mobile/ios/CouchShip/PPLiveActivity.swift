// Dynamic Island and Lock Screen Live Activity: the native half in the app (the JS half is src/liveactivity/liveActivity.ts; the UI is in the CouchShipLiveActivity extension).
// - Start, update, end: one per account, and JS gives a full copy of the content each time. It can only start by itself while the app is open (a system rule),
//   and when it is not open it relies on push (push-to-start, iOS 17.2+), so both kinds of tokens must be handed to JS to register with the account service.
// - "Allow" or an option tapped on the Dynamic Island: the system runs PPAnswerIntent inside the app process; here that item is first changed to "Sending", then handed to JS to send as Pane's answer.
//   If the app was killed by the system: the system starts only a background process with no UI and React Native does not start by itself, so startReact is called here to start it in the background (no window),
//   the answer is first stored in early and JS takes it after it starts; a cold start waits at most 25 seconds, and when JS is already open 12 seconds. With no result it writes "Not delivered to the computer, you can tap again" and does not keep it to resend later.
// Does nothing below iOS 17.2; normal push works as usual. None of it has been tested on a real device.
import ActivityKit
import Foundation
import React

@objc(PPLiveActivityCenter)
final class PPLiveActivityCenter: NSObject {
  static let shared = PPLiveActivityCenter()
  weak var module: PPLiveActivity?
  var enabled = true
  var startToken: String?
  var updateToken: (token: String, activity: String)?
  /// The answer handed to JS: req -> result (nil means not yet returned)
  var waiting: [String: (Bool) -> Void] = [:]
  /// Kept while JS has not started; timed-out ones are deleted and not resent when the app is opened later
  var early: [[String: Any]] = []
  /// Start React Native in the background (supplied by AppDelegate)
  static var startReact: (() -> Void)?
  private var observing = false
  /// The update token of each activity (activity id -> token): what is handed to the server must be that of the activity still kept (before, the last token seen was handed over; when two collided and one was ended, the server could keep updating the ended one while the kept one stayed on old numbers)
  private var tokens: [String: String] = [:]
  private var watched: Set<String> = []
  /// Activities the app ended itself: the computer also reports "all clear" and the server ends them itself, so there is no need to tell JS to invalidate the token
  private var selfEnded: Set<String> = []
  /// tokens, watched, selfEnded are read and written on different threads
  private let lock = NSLock()
  /// When each activity started (the system lets one stay up at most 8 hours and ends it itself at the limit, and the lock screen keeps the last content for several hours)
  private static let bornKey = "pp.la.born"
  /// After this long, replace it with a new one while the app is open (before the system's 8-hour limit), so the lock screen does not sit on stale numbers after the limit
  static let renewAfter: TimeInterval = 7 * 3600

  @objc static func install() {
    shared.installIfNeeded()
  }

  func installIfNeeded() {
    guard #available(iOS 17.2, *), !observing else { return }
    observing = true
    PPAnswerIntent.handler = { pcId, card, choice, label in
      await PPLiveActivityCenter.shared.answer(pcId: pcId, card: card, choice: choice, label: label)
    }
    // The token used to start the Dynamic Island (one per phone, it can change)
    Task {
      for await data in Activity<PPActivityAttributes>.pushToStartTokenUpdates {
        let hex = data.map { String(format: "%02x", $0) }.joined()
        await MainActor.run {
          self.startToken = hex
          self.module?.emit("startToken", hex)
        }
      }
    }
    // Whether started by the app or by push, catch its update token; when a new one appears tell JS, and while the app is open re-check it against the local ledger
    // (the one started by push may collide with the app's own, or carry the server's old numbers)
    Task {
      for await activity in Activity<PPActivityAttributes>.activityUpdates {
        self.watchToken(activity)
        await MainActor.run { self.module?.emit("activityChanged", activity.id) }
      }
    }
    for a in Activity<PPActivityAttributes>.activities { watchToken(a) }
  }

  @available(iOS 17.2, *)
  func watchToken(_ activity: Activity<PPActivityAttributes>) {
    let id = activity.id
    let seen = lock.withLock { !watched.insert(id).inserted }
    if seen { return }
    _ = born(activity)
    Task {
      for await data in activity.pushTokenUpdates {
        let hex = data.map { String(format: "%02x", $0) }.joined()
        self.lock.withLock { self.tokens[id] = hex }
        await MainActor.run {
          // Hand over only the token of the kept one (the one that collided will be ended right away)
          if self.current()?.id ?? id == id {
            self.updateToken = (hex, id)
            self.module?.emit("updateToken", ["token": hex, "activity": id])
          }
        }
      }
    }
    // This activity ended (the system's 8-hour limit, the user swiped it away on the lock screen, or the app ended it): when none are left, tell JS,
    // and JS invalidates the update token of that activity on the server and re-registers the start token, so when the app is not open the server starts a new one instead of continuing to update one that is gone
    Task {
      for await st in activity.activityStateUpdates where st == .ended || st == .dismissed {
        let byApp = self.lock.withLock {
          self.tokens[id] = nil
          return self.selfEnded.remove(id) != nil
        }
        await MainActor.run {
          self.forget(id)
          if self.updateToken?.activity == id { self.updateToken = nil }
          if !byApp && self.current() == nil { self.module?.emit("activityGone", id) }
        }
        break
      }
    }
  }

  /// When this activity started (the time it was first seen, stored, and remembered across app restarts)
  @available(iOS 17.2, *)
  func born(_ a: Activity<PPActivityAttributes>) -> Date {
    var all = UserDefaults.standard.dictionary(forKey: Self.bornKey) as? [String: Double] ?? [:]
    if let t = all[a.id] { return Date(timeIntervalSince1970: t) }
    let now = Date().timeIntervalSince1970
    all[a.id] = now
    // Do not keep ended ones: keep only those still alive
    let live = Set(Activity<PPActivityAttributes>.activities.map(\.id))
    all = all.filter { live.contains($0.key) || $0.key == a.id }
    UserDefaults.standard.set(all, forKey: Self.bornKey)
    return Date(timeIntervalSince1970: now)
  }

  func forget(_ id: String) {
    var all = UserDefaults.standard.dictionary(forKey: Self.bornKey) as? [String: Double] ?? [:]
    all[id] = nil
    UserDefaults.standard.set(all, forKey: Self.bornKey)
  }

  // MARK: Start, update, end

  @available(iOS 17.2, *)
  func current() -> Activity<PPActivityAttributes>? {
    // When two collide keep the newest one (the one started by push or the one the app started) and end the older one
    Activity<PPActivityAttributes>.activities
      .filter { $0.activityState == .active || $0.activityState == .stale }
      .max { born($0) < born($1) }
  }

  /// Hand the update token of the kept activity to JS to register (after ending the others, when the app returns to the foreground)
  @available(iOS 17.2, *)
  func emitCurrentToken() {
    guard let a = current() else { return }
    let t = lock.withLock { tokens[a.id] }
    guard let t else { return }
    DispatchQueue.main.async {
      self.updateToken = (t, a.id)
      self.module?.emit("updateToken", ["token": t, "activity": a.id])
    }
  }

  @available(iOS 17.2, *)
  func apply(_ state: PPActivityAttributes.ContentState?) async {
    let all = Activity<PPActivityAttributes>.activities
    guard let state, enabled else {
      lock.withLock { for a in all { selfEnded.insert(a.id) } }
      for a in all { await a.end(nil, dismissalPolicy: .immediate) }
      return
    }
    let content = ActivityContent(state: state, staleDate: nil)
    if let a = current() {
      // Only one per account: end the extras (the push-started one collided with the app-started one), and switch the server to the token of the kept one
      var ended = false
      for other in all where other.id != a.id {
        await other.end(nil, dismissalPolicy: .immediate)
        ended = true
      }
      // Up for almost 8 hours: while the app is open, replace it with a new one (after the system ends it at the limit, the lock screen keeps the last content for several hours and the server cannot push to it).
      // While the app is in the background the system does not allow starting a new one, so keep updating this one
      if Date().timeIntervalSince(born(a)) > Self.renewAfter, ActivityAuthorizationInfo().areActivitiesEnabled,
        let fresh = try? Activity<PPActivityAttributes>.request(attributes: PPActivityAttributes(), content: content, pushType: .token)
      {
        watchToken(fresh)
        await a.end(nil, dismissalPolicy: .immediate)
        return
      }
      await a.update(content)
      if ended || updateToken?.activity != a.id { emitCurrentToken() }
      return
    }
    guard ActivityAuthorizationInfo().areActivitiesEnabled else { return }
    do {
      let a = try Activity<PPActivityAttributes>.request(attributes: PPActivityAttributes(), content: content, pushType: .token)
      watchToken(a)
    } catch {
      // Without push permission (a build without aps-environment, such as a dev build on the simulator), requesting with a push token is rejected:
      // fall back to the kind that is updated only by the app itself while it is open (no update token, so it will not change while the app is not open)
      NSLog("[la] request with push failed: %@", String(describing: error))
      do {
        _ = try Activity<PPActivityAttributes>.request(attributes: PPActivityAttributes(), content: content, pushType: nil)
      } catch {
        // The system does not allow starting one while the app is not in the foreground; wait for a push or the next time the app is opened
        NSLog("[la] request failed: %@", String(describing: error))
      }
    }
  }

  // MARK: "Allow" or an option tapped on the Dynamic Island

  @available(iOS 17.2, *)
  func setUi(card: String, s: String, choice: String) async {
    guard let a = current() else { return }
    var st = a.content.state
    guard st.top?.card == card else { return }
    st.ui = PPLaUi(s: s, card: card, c: choice, title: nil)
    await a.update(ActivityContent(state: st, staleDate: nil))
  }

  @available(iOS 17.2, *)
  func answer(pcId: String, card: String, choice: String, label: String) async {
    await setUi(card: card, s: "sending", choice: label)
    let req = UUID().uuidString
    let body: [String: Any] = ["pc_id": pcId, "card": card, "choice": choice, "label": label, "req": req]
    let ok: Bool = await withCheckedContinuation { cont in
      DispatchQueue.main.async {
        var done = false
        let finish: (Bool) -> Void = { r in
          if done { return }
          done = true
          self.waiting[req] = nil
          self.early.removeAll { ($0["req"] as? String) == req }
          cont.resume(returning: r)
        }
        self.waiting[req] = finish
        var cold = false
        if let m = self.module, m.listening {
          m.emit("answer", body)
        } else {
          // JS has not started: store it first and start React Native (one already starting does not start a second); JS's startLiveActivity will take it
          cold = true
          self.early.append(body)
          PPLiveActivityCenter.startReact?()
        }
        // When woken in the background the system gives only a short while: with JS open wait at most 12 seconds (including 5 seconds without confirmation counting as not delivered);
        // a cold start must load JS, read the keychain, restore the ledger, and connect to the relay, waiting at most 25 seconds [untested: how long it takes on a real device, and whether the system allows that long]
        DispatchQueue.main.asyncAfter(deadline: .now() + (cold ? 25 : 12)) { finish(false) }
      }
    }
    if !ok { await setUi(card: card, s: "failed", choice: label) }
  }
}

@objc(PPLiveActivity)
final class PPLiveActivity: RCTEventEmitter {
  var listening = false

  override static func requiresMainQueueSetup() -> Bool { true }
  override func supportedEvents() -> [String]! { ["startToken", "updateToken", "answer", "activityChanged", "activityGone"] }
  override func startObserving() {
    listening = true
    let c = PPLiveActivityCenter.shared
    c.module = self
    c.installIfNeeded()
    if let t = c.startToken { emit("startToken", t) }
    if let u = c.updateToken { emit("updateToken", ["token": u.token, "activity": u.activity]) }
  }
  override func stopObserving() { listening = false }

  func emit(_ name: String, _ body: Any) {
    if listening { sendEvent(withName: name, body: body) }
  }

  @objc(support:rejecter:)
  func support(_ resolve: RCTPromiseResolveBlock, rejecter reject: RCTPromiseRejectBlock) {
    if #available(iOS 17.2, *) {
      resolve(["supported": true, "enabled": ActivityAuthorizationInfo().areActivitiesEnabled])
    } else {
      resolve(["supported": false, "enabled": false])
    }
  }

  @objc(setEnabled:resolver:rejecter:)
  func setEnabled(_ on: Bool, resolver resolve: @escaping RCTPromiseResolveBlock, rejecter reject: RCTPromiseRejectBlock) {
    PPLiveActivityCenter.shared.enabled = on
    resolve(nil)
  }

  /// A full copy of the content (LaState in state.ts, wrapped in {state}); null ends it
  @objc(sync:resolver:rejecter:)
  func sync(_ json: String?, resolver resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
    guard #available(iOS 17.2, *) else { resolve(nil); return }
    var state: PPActivityAttributes.ContentState?
    if let json, let data = json.data(using: .utf8) {
      struct Wrap: Decodable { let state: PPActivityAttributes.ContentState }
      do { state = try JSONDecoder().decode(Wrap.self, from: data).state } catch {
        reject("bad_state", "cannot parse Dynamic Island content: \(error)", error)
        return
      }
    }
    Task {
      await PPLiveActivityCenter.shared.apply(state)
      resolve(nil)
    }
  }

  @objc(refreshTokens:rejecter:)
  func refreshTokens(_ resolve: RCTPromiseResolveBlock, rejecter reject: RCTPromiseRejectBlock) {
    let c = PPLiveActivityCenter.shared
    if let t = c.startToken { emit("startToken", t) }
    // Hand over only the token of the one currently kept (the token of an ended one is not handed over again)
    if #available(iOS 17.2, *) {
      c.emitCurrentToken()
    } else if let u = c.updateToken {
      emit("updateToken", ["token": u.token, "activity": u.activity])
    }
    resolve(nil)
  }

  @objc(answerReceived:ok:)
  func answerReceived(_ req: String, ok: Bool) {
    DispatchQueue.main.async { PPLiveActivityCenter.shared.waiting[req]?(ok) }
  }

  @objc(takePendingAnswers:rejecter:)
  func takePendingAnswers(_ resolve: RCTPromiseResolveBlock, rejecter reject: RCTPromiseRejectBlock) {
    let c = PPLiveActivityCenter.shared
    let list = c.early
    c.early = []
    resolve(list)
  }

  // Dev builds use sandbox and release builds use production (the server picks the APNs address by this)
  @objc(environment:rejecter:)
  func environment(_ resolve: RCTPromiseResolveBlock, rejecter reject: RCTPromiseRejectBlock) {
    #if DEBUG
    resolve("sandbox")
    #else
    resolve("production")
    #endif
  }
}
