// Native step of Apple and Google sign-in (the JS side is src/services/signIn.ts). No third-party SDK.
// - apple: the system "Sign in with Apple" sheet; the identityToken (id_token) goes to JS, which sends it to the account service POST /v1/auth/apple.
//   Needs the developer account to enable this capability for the app (com.apple.developer.applesignin in the provisioning profile) and the build setting CS_APPLE_SIGN_IN set to YES.
// - webAuth: the system web sign-in sheet (ASWebAuthenticationSession), used by Google sign-in: opens the authorization URL, waits for the redirect to callbackScheme, and hands the redirect URL to JS.
// Build configuration (two Info.plist entries, values come from build settings, empty if unset): CSAppleSignIn, CSGoogleIOSClientID.
import AuthenticationServices
import Foundation
import React
import UIKit

@objc(PPSignIn)
final class PPSignIn: NSObject, ASAuthorizationControllerDelegate, ASAuthorizationControllerPresentationContextProviding, ASWebAuthenticationPresentationContextProviding {
  private var appleResolve: RCTPromiseResolveBlock?
  private var appleReject: RCTPromiseRejectBlock?
  private var appleController: ASAuthorizationController?
  private var webSession: ASWebAuthenticationSession?

  @objc static func requiresMainQueueSetup() -> Bool { false }

  @objc func constantsToExport() -> [AnyHashable: Any]! {
    let info = Bundle.main.infoDictionary ?? [:]
    let apple = (info["CSAppleSignIn"] as? String ?? "").uppercased()
    return [
      "appleEnabled": apple == "YES" || apple == "TRUE" || apple == "1",
      "googleIosClientId": (info["CSGoogleIOSClientID"] as? String ?? "").trimmingCharacters(in: .whitespaces),
    ]
  }

  private func keyWindow() -> UIWindow {
    let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
    return scenes.flatMap { $0.windows }.first { $0.isKeyWindow } ?? scenes.first?.windows.first ?? UIWindow()
  }

  // MARK: Apple

  @objc(apple:rejecter:)
  func apple(_ resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
    startApple(nonce: nil, resolve, reject)
  }

  /// With nonce: JS has already computed sha256hex from the server-issued nonce and the server address and puts it into the request as is,
  /// Apple writes it unchanged into the id_token nonce, and the server checks it with the same algorithm.
  @objc(appleNonce:resolver:rejecter:)
  func appleNonce(_ nonce: String, resolver resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
    startApple(nonce: nonce, resolve, reject)
  }

  private func startApple(nonce: String?, _ resolve: @escaping RCTPromiseResolveBlock, _ reject: @escaping RCTPromiseRejectBlock) {
    DispatchQueue.main.async {
      if self.appleResolve != nil {
        reject("failed", "already running", nil)
        return
      }
      let req = ASAuthorizationAppleIDProvider().createRequest()
      // fullName: pre-fill the name for the "What's your name?" step. Apple only provides it the first time this Apple ID authorizes this app; afterwards it is empty
      req.requestedScopes = [.fullName, .email]
      if let nonce = nonce { req.nonce = nonce }
      let c = ASAuthorizationController(authorizationRequests: [req])
      c.delegate = self
      c.presentationContextProvider = self
      self.appleResolve = resolve
      self.appleReject = reject
      self.appleController = c
      c.performRequests()
    }
  }

  func presentationAnchor(for controller: ASAuthorizationController) -> ASPresentationAnchor { keyWindow() }

  func authorizationController(controller: ASAuthorizationController, didCompleteWithAuthorization authorization: ASAuthorization) {
    defer { clearApple() }
    guard let cred = authorization.credential as? ASAuthorizationAppleIDCredential,
          let data = cred.identityToken, let token = String(data: data, encoding: .utf8) else {
      appleReject?("failed", "no identity token", nil)
      return
    }
    // The name is not in the id_token, so it is handed to JS separately; omitted if not provided (not the first authorization, or the user removed it)
    var out: [String: Any] = ["id_token": token]
    if let n = cred.fullName {
      let s = PersonNameComponentsFormatter.localizedString(from: n, style: .default, options: []).trimmingCharacters(in: .whitespacesAndNewlines)
      if !s.isEmpty { out["name"] = s }
    }
    appleResolve?(out)
  }

  func authorizationController(controller: ASAuthorizationController, didCompleteWithError error: Error) {
    defer { clearApple() }
    let code = (error as? ASAuthorizationError)?.code
    // User tapped cancel: no error. 1000 (unknown) usually means the capability is not enabled or the simulator is not signed in to an Apple account, so it counts as a failure.
    appleReject?(code == .canceled ? "cancelled" : "failed", "\((error as NSError).domain) \((error as NSError).code)", nil)
  }

  private func clearApple() {
    appleResolve = nil
    appleReject = nil
    appleController = nil
  }

  // MARK: Web sign-in (Google)

  @objc(webAuth:callbackScheme:resolver:rejecter:)
  func webAuth(_ url: String, callbackScheme: String, resolver resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
    guard let u = URL(string: url) else {
      reject("failed", "bad url", nil)
      return
    }
    DispatchQueue.main.async {
      let s = ASWebAuthenticationSession(url: u, callbackURLScheme: callbackScheme) { cb, err in
        self.webSession = nil
        if let cb = cb {
          resolve(cb.absoluteString)
        } else if let e = err as? ASWebAuthenticationSessionError, e.code == .canceledLogin {
          reject("cancelled", "cancelled", nil)
        } else {
          reject("failed", err.map { "\(($0 as NSError).domain) \(($0 as NSError).code)" } ?? "no callback", nil)
        }
      }
      s.presentationContextProvider = self
      // Do not share sign-in state with Safari: the user picks an account every time, and no Google sign-in is left behind
      s.prefersEphemeralWebBrowserSession = true
      self.webSession = s
      if !s.start() {
        self.webSession = nil
        reject("failed", "could not start", nil)
      }
    }
  }

  func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor { keyWindow() }
}
