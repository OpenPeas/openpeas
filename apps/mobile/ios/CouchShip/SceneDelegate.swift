import UIKit
import React
import React_RCTAppDelegate

// Creates the window for the scene and starts React Native in it.
class SceneDelegate: UIResponder, UIWindowSceneDelegate {
  var window: UIWindow?

  func scene(
    _ scene: UIScene,
    willConnectTo session: UISceneSession,
    options connectionOptions: UIScene.ConnectionOptions
  ) {
    guard let windowScene = scene as? UIWindowScene,
          let appDelegate = UIApplication.shared.delegate as? AppDelegate,
          let delegate = appDelegate.reactNativeDelegate,
          let rootView = appDelegate.reactRootView() else { return }

    let window = UIWindow(windowScene: windowScene)
    self.window = window
    appDelegate.window = window

    // Same as RCTReactNativeFactory.startReactNative, except React Native may already have been started in the background (an answer tapped in the Dynamic Island); reuse that one
    let vc = delegate.createRootViewController()
    delegate.setRootView(rootView, toRootViewController: vc)
    window.rootViewController = vc
    window.makeKeyAndVisible()
    // The opening screen continues from the system launch screen; if the UI was already built in the background (Dynamic Island), no need to cover it again
    if !PPLinks.ready { LaunchView.show(in: window) }

    // Link carried by a cold start (Dynamic Island tap, the system camera scanning a code on the computer): picked up by PPLinks.initialURL once JS is running (src/links/appLinks.ts)
    if let url = connectionOptions.urlContexts.first?.url {
      PPLinks.initial = url.absoluteString
    } else if let activity = connectionOptions.userActivities.first(where: { $0.activityType == NSUserActivityTypeBrowsingWeb }),
              let url = activity.webpageURL {
      PPLinks.initial = url.absoluteString
    }
  }

  // Links that arrive while the app is open or in the background: post RCTOpenURLNotification like RCTLinkingManager, and JS's Linking 'url' event receives it
  func scene(_ scene: UIScene, openURLContexts URLContexts: Set<UIOpenURLContext>) {
    for ctx in URLContexts { PPLinks.post(ctx.url) }
  }

  // Universal link (https://openpeas.com/pair#…, older computers use couchship.com)
  func scene(_ scene: UIScene, continue userActivity: NSUserActivity) {
    if userActivity.activityType == NSUserActivityTypeBrowsingWeb, let url = userActivity.webpageURL {
      PPLinks.post(url)
    }
  }
}

/// Hands the cold-start link to JS (under the new architecture Linking.getInitialURL cannot read UIScene launch options). Registered in PPLinks.m.
@objc(PPLinks)
class PPLinks: NSObject {
  static var initial: String?
  static var ready = false

  /// The first screen has been drawn (src/links/appLinks.ts): the launch screen can fade out
  @objc func launchReady() {
    DispatchQueue.main.async {
      PPLinks.ready = true
      LaunchView.current?.finish()
    }
  }

  static func post(_ url: URL) {
    NotificationCenter.default.post(name: Notification.Name("RCTOpenURLNotification"), object: nil, userInfo: ["url": url.absoluteString])
  }

  @objc static func requiresMainQueueSetup() -> Bool { false }

  @objc func initialURL(_ resolve: RCTPromiseResolveBlock, rejecter reject: RCTPromiseRejectBlock) {
    resolve(PPLinks.initial)
  }
}
