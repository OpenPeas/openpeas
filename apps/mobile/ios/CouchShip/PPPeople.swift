// A few native helpers for contacts (src/people/native.ts):
// - checkSensitive: received images first go through the system sensitive-content detection (iOS 17+, SensitiveContentAnalysis); if nudity is detected it returns true and the conversation page blurs it first
//   It only takes effect if the user has "Settings > Privacy & Security > Sensitive Content Warning" turned on; if it is off, the OS version is too old,
//   the com.apple.developer.sensitivecontentanalysis.client entitlement is missing, or an error occurs, it returns false (shown as usual).
//   [This entitlement must be enabled for the App ID in the developer account and the provisioning profile regenerated, so this build did not add it to CouchShip.entitlements; see CouchShipNotify/README.md for the steps]
// - smallJpeg: shrink the avatar into the small image carried on an add-contact request.
// - cropJpeg: when changing the avatar, crop out the area chosen with "move and scale" and compress it to 256x256.
// - preview: open a local file with the system preview (QuickLook), which brings sharing and saving to "Files".
// [Not compiled] This package does not build the whole app.
import Foundation
import QuickLook
import React
import UIKit
import DeviceCheck
#if canImport(SensitiveContentAnalysis)
import SensitiveContentAnalysis
#endif

@objc(PPPeople)
final class PPPeople: NSObject, QLPreviewControllerDataSource {
  @objc static func requiresMainQueueSetup() -> Bool { false }

  private var previewURL: URL?

  @objc(checkSensitive:resolver:rejecter:)
  func checkSensitive(_ path: String, resolver resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
    #if canImport(SensitiveContentAnalysis)
    if #available(iOS 17.0, *) {
      let analyzer = SCSensitivityAnalyzer()
      guard analyzer.analysisPolicy != .disabled else { return resolve(false) }
      let url = URL(fileURLWithPath: path.hasPrefix("file://") ? String(path.dropFirst(7)) : path)
      Task {
        do {
          let r = try await analyzer.analyzeImage(at: url)
          resolve(r.isSensitive)
        } catch {
          resolve(false)
        }
      }
      return
    }
    #endif
    resolve(false)
  }

  @objc(preview:mime:resolver:rejecter:)
  func preview(_ path: String, mime: String, resolver resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
    let url = URL(fileURLWithPath: path.hasPrefix("file://") ? String(path.dropFirst(7)) : path)
    DispatchQueue.main.async {
      guard FileManager.default.fileExists(atPath: url.path), QLPreviewController.canPreview(url as QLPreviewItem), let top = Self.topController() else { return resolve(false) }
      self.previewURL = url
      let ql = QLPreviewController()
      ql.dataSource = self
      top.present(ql, animated: true)
      resolve(true)
    }
  }

  /// Shrink the avatar into the small image carried on an add-contact request: long side `side`, JPEG, at most maxBytes; returns nil if it cannot be read or cannot be compressed enough
  @objc(smallJpeg:side:maxBytes:resolver:rejecter:)
  func smallJpeg(_ b64: String, side: NSNumber, maxBytes: NSNumber, resolver resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
    DispatchQueue.global(qos: .userInitiated).async {
      guard let data = Data(base64Encoded: b64), let img = UIImage(data: data), img.size.width > 0, img.size.height > 0 else { return resolve(nil) }
      let k = min(1, CGFloat(side.doubleValue) / max(img.size.width, img.size.height))
      let size = CGSize(width: max(1, (img.size.width * k).rounded()), height: max(1, (img.size.height * k).rounded()))
      let format = UIGraphicsImageRendererFormat()
      format.scale = 1
      format.opaque = true
      let small = UIGraphicsImageRenderer(size: size, format: format).image { _ in img.draw(in: CGRect(origin: .zero, size: size)) }
      for q in [0.8, 0.6, 0.4, 0.2] as [CGFloat] {
        if let out = small.jpegData(compressionQuality: q), out.count <= maxBytes.intValue { return resolve(out.base64EncodedString()) }
      }
      resolve(nil)
    }
  }

  /// The range chosen on the "move and scale" page when changing the avatar: crop a square from the chosen photo by proportion,
  /// compress it to a side x side JPEG of at most maxBytes (if it cannot be compressed, lower the quality first, then shrink one step). fx, fy, fw, fh are the fractions it takes up in the upright photo (0 to 1).
  /// Returns nil if it cannot be read or cropped, and the page says "This photo cannot be read, try another one".
  @objc(cropJpeg:fx:fy:fw:fh:side:maxBytes:resolver:rejecter:)
  func cropJpeg(_ uri: String, fx: NSNumber, fy: NSNumber, fw: NSNumber, fh: NSNumber, side: NSNumber, maxBytes: NSNumber, resolver resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
    DispatchQueue.global(qos: .userInitiated).async {
      let path = uri.hasPrefix("file://") ? (URL(string: uri)?.path ?? String(uri.dropFirst(7))) : uri
      guard let img = UIImage(contentsOfFile: path), img.size.width > 0, img.size.height > 0 else { return resolve(nil) }
      let W = img.size.width, H = img.size.height
      let x = CGFloat(fx.doubleValue) * W, y = CGFloat(fy.doubleValue) * H
      let cw = max(1, min(CGFloat(fw.doubleValue) * W, CGFloat(fh.doubleValue) * H))
      for s in [side.doubleValue, side.doubleValue * 0.8, side.doubleValue * 0.6] {
        let px = CGFloat(s.rounded())
        let k = px / cw
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        format.opaque = true
        // draw orients the photo by its own orientation, so photos taken in landscape or portrait are both right
        let out = UIGraphicsImageRenderer(size: CGSize(width: px, height: px), format: format).image { ctx in
          UIColor.white.setFill()
          ctx.fill(CGRect(x: 0, y: 0, width: px, height: px))
          img.draw(in: CGRect(x: -x * k, y: -y * k, width: W * k, height: H * k))
        }
        for q in [0.85, 0.7, 0.55, 0.4, 0.25] as [CGFloat] {
          if let data = out.jpegData(compressionQuality: q), data.count <= maxBytes.intValue { return resolve(data.base64EncodedString()) }
        }
      }
      resolve(nil)
    }
  }

  /// Transliterate a name into Latin letters (a Chinese name to pinyin, José -> jose), used as a fallback when composing an ID. Uses the system's built-in transform, no extra dictionary
  @objc(latin:resolver:rejecter:)
  func latin(_ text: String, resolver resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
    let out = text.applyingTransform(.toLatin, reverse: false)?.applyingTransform(.stripDiacritics, reverse: false) ?? text
    resolve(out.lowercased())
  }

  /// Real-phone check before claiming an ID (layer 1):
  /// App Attest generates a key for this use and attests a hash (a hash of the ticket, the name, and the person id, computed the same way by the server); DeviceCheck gives a further token,
  /// which the server uses to ask Apple "how many IDs has this phone claimed". The simulator, unsupported models, and Apple-side errors all return nil, and the UI says "this phone cannot claim an ID right now".
  /// No entitlement needed: TestFlight and App Store builds automatically use the production environment
  @objc(phoneProof:resolver:rejecter:)
  func phoneProof(_ hashB64: String, resolver resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
    guard let hash = Data(base64Encoded: hashB64), hash.count == 32 else { return resolve(nil) }
    let attest = DCAppAttestService.shared
    guard attest.isSupported, DCDevice.current.isSupported else { return resolve(nil) }
    attest.generateKey { keyId, err in
      guard let keyId, err == nil else { return resolve(nil) }
      attest.attestKey(keyId, clientDataHash: hash) { attestation, err in
        guard let attestation, err == nil else { return resolve(nil) }
        DCDevice.current.generateToken { token, err in
          guard let token, err == nil else { return resolve(nil) }
          resolve(["platform": "ios", "key_id": keyId, "attestation": attestation.base64EncodedString(), "device_token": token.base64EncodedString()])
        }
      }
    }
  }

  func numberOfPreviewItems(in controller: QLPreviewController) -> Int { previewURL == nil ? 0 : 1 }
  func previewController(_ controller: QLPreviewController, previewItemAt index: Int) -> QLPreviewItem { (previewURL ?? URL(fileURLWithPath: "/")) as QLPreviewItem }

  private static func topController() -> UIViewController? {
    let scene = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first { $0.activationState == .foregroundActive }
    var top = scene?.windows.first { $0.isKeyWindow }?.rootViewController
    while let next = top?.presentedViewController { top = next }
    return top
  }
}
