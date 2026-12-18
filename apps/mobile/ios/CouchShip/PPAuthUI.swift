// Two system UI pieces used on the sign-in page. JS side: src/screens/pairing/AppleButton.tsx, legalLinks.ts.
// - PPAppleButton: the system "Sign in with Apple" button ASAuthorizationAppleIDButton. Apple review requires using the system button or drawing it per the guidelines;
//   using the system one is simplest: the text in each language ("Sign in with Apple", "Sign up with Apple"), the logo, and the black and white styles are all supplied by the system, and we may not change the text or color.
//   type: signIn (sign-in page) / signUp (sign-up page); dark: dark mode uses the white style (a black button cannot sit on a dark background). Corner radius = half the height, making a capsule.
//   A tap only sends onAppleTap (naming it onPress would clash with RN's built-in bubbling event topPress and cause a red screen at launch); the real sign-in sheet is still shown by PPSignIn.apple (logic unchanged).
// - PPSafari: an in-app Safari page (SFSafariViewController) that opens the privacy policy, terms of use, and source code.
import AuthenticationServices
import Foundation
import React
import SafariServices
import UIKit

@objc(PPAppleButtonView)
final class PPAppleButtonView: UIView {
  @objc var onAppleTap: RCTDirectEventBlock?
  @objc var buttonType: NSString = "signIn" { didSet { if oldValue != buttonType { rebuild() } } }
  @objc var dark: Bool = false { didSet { if oldValue != dark { rebuild() } } }

  private var button: ASAuthorizationAppleIDButton?

  override init(frame: CGRect) {
    super.init(frame: frame)
    rebuild()
  }

  required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

  /// The type and color of the system button can only be set at creation; changing them rebuilds it
  private func rebuild() {
    button?.removeFromSuperview()
    let type: ASAuthorizationAppleIDButton.ButtonType = buttonType == "signUp" ? .signUp : buttonType == "continue" ? .continue : .signIn
    let b = ASAuthorizationAppleIDButton(authorizationButtonType: type, authorizationButtonStyle: dark ? .white : .black)
    b.translatesAutoresizingMaskIntoConstraints = false
    b.addTarget(self, action: #selector(tapped), for: .touchUpInside)
    addSubview(b)
    NSLayoutConstraint.activate([
      b.leadingAnchor.constraint(equalTo: leadingAnchor),
      b.trailingAnchor.constraint(equalTo: trailingAnchor),
      b.topAnchor.constraint(equalTo: topAnchor),
      b.bottomAnchor.constraint(equalTo: bottomAnchor),
    ])
    button = b
    setNeedsLayout()
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    button?.cornerRadius = bounds.height / 2
  }

  @objc private func tapped() {
    onAppleTap?([:])
  }
}

@objc(PPAppleButtonManager)
final class PPAppleButtonManager: RCTViewManager {
  override static func requiresMainQueueSetup() -> Bool { true }
  override func view() -> UIView! { PPAppleButtonView(frame: .zero) }
}

@objc(PPSafari)
final class PPSafari: NSObject {
  @objc static func requiresMainQueueSetup() -> Bool { false }

  private func topController() -> UIViewController? {
    let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
    let window = scenes.flatMap { $0.windows }.first { $0.isKeyWindow } ?? scenes.first?.windows.first
    var top = window?.rootViewController
    while let p = top?.presentedViewController { top = p }
    return top
  }

  /// Only opens https; when it cannot open (no page can be presented) it rejects, and JS falls back to the system browser
  @objc(open:resolver:rejecter:)
  func open(_ url: String, resolver resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
    guard let u = URL(string: url), u.scheme?.lowercased() == "https" else {
      reject("failed", "bad url", nil)
      return
    }
    DispatchQueue.main.async {
      guard let top = self.topController() else {
        reject("failed", "no controller", nil)
        return
      }
      let vc = SFSafariViewController(url: u)
      vc.preferredControlTintColor = UIColor(red: 0xB4 / 255, green: 0x53 / 255, blue: 0x0C / 255, alpha: 1)
      top.present(vc, animated: true)
      resolve(nil)
    }
  }
}
