import UIKit
import React
import React_RCTAppDelegate
import ReactAppDependencyProvider

@main
class AppDelegate: UIResponder, UIApplicationDelegate {
  var window: UIWindow?

  var reactNativeDelegate: ReactNativeDelegate?
  var reactNativeFactory: RCTReactNativeFactory?

  // iOS 27 requires UIScene lifecycle; the window is created in SceneDelegate.
  // `window` is kept here because RN reads application.delegate.window.
  func application(
    _ application: UIApplication,
    didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil
  ) -> Bool {
    let delegate = ReactNativeDelegate()
    let factory = RCTReactNativeFactory(delegate: delegate)
    delegate.dependencyProvider = RCTAppDependencyProvider()

    reactNativeDelegate = delegate
    reactNativeFactory = factory

    // Push (PPPush.m): act as the notification center delegate from launch, so a notification tapped on cold start is also received
    (NSClassFromString("PPPushCenter") as? NSObject.Type)?.perform(NSSelectorFromString("install"))
    // Dynamic Island (PPLiveActivity.swift): from launch, catch the push token and answers tapped on the Dynamic Island (also used when the system wakes the app in the background)
    PPLiveActivityCenter.install()
    // "Allow" tapped on the Dynamic Island after the system killed the app: the system starts only this process in the background with no UI (SceneDelegate is not used),
    // so native must start React Native first for the answer to be sent the way Pane sends it (encryption, confirmation, resend). No window is opened, so the user sees no UI.
    PPLiveActivityCenter.startReact = { [weak self] in _ = self?.reactRootView() }
    // Background updates (PPBackground.swift): background refresh must be registered before launch finishes; when the app is not open, start React Native first here too
    PPBackgroundCenter.startReact = PPLiveActivityCenter.startReact
    PPBackgroundCenter.install()
    return true
  }

  /// The whole app has only one React Native UI: if it was started in the background, SceneDelegate takes it and puts it in the window when the app is opened, and does not start a second one (otherwise sign-in and the relay connection would run twice)
  private(set) var rootView: UIView?
  func reactRootView() -> UIView? {
    if let v = rootView { return v }
    guard let factory = reactNativeFactory else { return nil }
    let v = factory.rootViewFactory.view(withModuleName: "CouchShip", initialProperties: nil, launchOptions: nil)
    rootView = v
    return v
  }

  // Hand the APNs token to PPPush.m (converted to a hex string)
  func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data) {
    let hex = deviceToken.map { String(format: "%02x", $0) }.joined()
    NotificationCenter.default.post(name: Notification.Name("PPPushToken"), object: hex)
  }

  func application(_ application: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: Error) {
    NotificationCenter.default.post(name: Notification.Name("PPPushTokenError"), object: error.localizedDescription)
  }

  // When a notification arrives the system also wakes the app (the server's notifications carry content-available): fetch new content once in the background. Sign-in alerts are unrelated to things on the computer, so they do not fetch
  func application(
    _ application: UIApplication,
    didReceiveRemoteNotification userInfo: [AnyHashable: Any],
    fetchCompletionHandler completionHandler: @escaping (UIBackgroundFetchResult) -> Void
  ) {
    let kind = (userInfo["pp"] as? [String: Any])?["kind"] as? String
    guard application.applicationState == .background, kind != "login_notice" else { return completionHandler(.noData) }
    PPBackgroundCenter.shared.ask("push") { ok in completionHandler(ok ? .newData : .noData) }
  }

  func application(
    _ application: UIApplication,
    configurationForConnecting connectingSceneSession: UISceneSession,
    options: UIScene.ConnectionOptions
  ) -> UISceneConfiguration {
    UISceneConfiguration(name: "Default Configuration", sessionRole: connectingSceneSession.role)
  }
}

class ReactNativeDelegate: RCTDefaultReactNativeFactoryDelegate {
  // The app-opening view (LaunchView.swift) is laid over the top of the window; the base color is the same when the React Native underneath is not drawn yet, so there is no black screen
  override func customize(_ rootView: RCTRootView) {
    super.customize(rootView)
    rootView.backgroundColor = UIColor(named: "BootSplashBackground")
  }

  override func sourceURL(for bridge: RCTBridge) -> URL? {
    self.bundleURL()
  }

  override func bundleURL() -> URL? {
#if DEBUG
    RCTBundleURLProvider.sharedSettings().jsBundleURL(forBundleRoot: "index")
#else
    Bundle.main.url(forResource: "main", withExtension: "jsbundle")
#endif
  }
}
