// A few system pieces used by the phone UI. JS side: src/ui/native/.
// - PPSymbol: system icons (SF Symbols), weight and size follow the text; uses the system transition when the name changes.
// - PPGlass: the backing of the floating bar. System glass from iOS 26, system blur before. Only the backing; RN lays the text on top.
// - PPMenu: long-press shows a system menu. Laid inside a row without blocking taps (taps still belong to RN's Pressable), and lifts the whole row on long press.
//   Releasing must no longer count as a tap: Pressable's onLongPress handles it. Do not stop RN's touch recognition here; it was already cancelled once when the system showed the menu, and cancelling again crashes (verified on a device).
// - PPMenuButton: a system menu shown by a single tap (choose model, choose permission, choose project, add image). It covers the area to tap, and RN draws the text and icon beneath it.
// - PPHaptics: haptics.
// - PPClipboard: put a piece of text on the system clipboard ("Copy" in a conversation, the copy button at the top right of a code block). Write only, never read.
// - PPNet: whether the phone itself has a network (backs the "not connected yet" row).
import Foundation
import Network
import React
import UIKit

@objc(PPSymbolView)
final class PPSymbolView: UIView {
  @objc var name: NSString = "" { didSet { if oldValue != name { apply(animated: oldValue.length > 0) } } }
  @objc var size: CGFloat = 17 { didSet { if oldValue != size { apply() } } }
  @objc var weight: NSString = "regular" { didSet { if oldValue != weight { apply() } } }
  @objc var color: UIColor? { didSet { image.tintColor = color } }

  private let image = UIImageView()

  override init(frame: CGRect) {
    super.init(frame: frame)
    isUserInteractionEnabled = false
    image.contentMode = .center
    addSubview(image)
  }

  required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

  override func layoutSubviews() {
    super.layoutSubviews()
    image.frame = bounds
  }

  private static let weights: [String: UIImage.SymbolWeight] = ["regular": .regular, "medium": .medium, "semibold": .semibold, "bold": .bold, "heavy": .heavy]

  private func apply(animated: Bool = false) {
    let config = UIImage.SymbolConfiguration(pointSize: size, weight: Self.weights[weight as String] ?? .regular)
    guard let next = UIImage(systemName: name as String, withConfiguration: config) else {
      image.image = nil
      return
    }
    if animated, window != nil, !UIAccessibility.isReduceMotionEnabled, #available(iOS 17.0, *) {
      image.setSymbolImage(next, contentTransition: .replace)
    } else {
      image.image = next
    }
  }
}

@objc(PPSymbolManager)
final class PPSymbolManager: RCTViewManager {
  override static func requiresMainQueueSetup() -> Bool { true }
  override func view() -> UIView! { PPSymbolView(frame: .zero) }
}

@objc(PPGlassView)
final class PPGlassView: UIView {
  /// Corner radius; 0 = capsule (half the height)
  @objc var corner: CGFloat = 0 { didSet { setNeedsLayout() } }
  /// The tint the glass takes on itself (the system tinted glass, like the blue "Continue" in Apple's own apps). If not set it is clear glass. Ignored before iOS 26.
  @objc var tint: UIColor? { didSet { if oldValue != tint { applyGlass() } } }
  /// Follows the finger: when a finger presses, the glass swells and brightens by itself (like system glass buttons). While on, this glass also receives touches itself, and taps still belong to RN's Pressable.
  @objc var lively: Bool = false { didSet { if oldValue != lively { isUserInteractionEnabled = lively; applyGlass() } } }

  private let effect = UIVisualEffectView()

  override init(frame: CGRect) {
    super.init(frame: frame)
    isUserInteractionEnabled = false
    if #available(iOS 26.0, *) {
      applyGlass()
    } else {
      effect.effect = UIBlurEffect(style: .systemThinMaterial)
      effect.clipsToBounds = true
      effect.layer.cornerCurve = .continuous
    }
    addSubview(effect)
  }

  private func applyGlass() {
    guard #available(iOS 26.0, *) else { return }
    let glass = UIGlassEffect(style: .regular)
    glass.tintColor = tint
    glass.isInteractive = lively
    effect.effect = glass
  }

  required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

  override func layoutSubviews() {
    super.layoutSubviews()
    effect.frame = bounds
    let r = corner > 0 ? min(corner, bounds.height / 2) : bounds.height / 2
    if #available(iOS 26.0, *) {
      effect.cornerConfiguration = .corners(radius: .fixed(Double(r)))
    } else {
      effect.layer.cornerRadius = r
    }
  }
}

@objc(PPGlassManager)
final class PPGlassManager: RCTViewManager {
  override static func requiresMainQueueSetup() -> Bool { true }
  override func view() -> UIView! { PPGlassView(frame: .zero) }
}

@objc(PPMenuView)
final class PPMenuView: UIView, UIContextMenuInteractionDelegate {
  /// [{ id, title, symbol, danger }]
  @objc var items: [NSDictionary] = []
  @objc var corner: CGFloat = 22
  @objc var onMenuPick: RCTDirectEventBlock?
  /// Attached to the outer piece (a block of text in a conversation): long-pressing anywhere in it shows the menu, while the text inside still receives taps itself (links work).
  /// Not set: laid inside a row as before and receives long presses itself, and the text on top does not receive touches (the rows on the home and task pages).
  @objc var wrap: Bool = false { didSet { if oldValue != wrap { place() } } }
  /// The background color of the lifted piece: when text with no background is lifted, a piece of the page color is put behind it, otherwise it floats in mid-air and is hard to read. Not set means transparent.
  @objc var backing: UIColor?

  private lazy var press = UIContextMenuInteraction(delegate: self)
  /// Which view the long press attaches to when wrap is set
  private weak var host: UIView?

  override init(frame: CGRect) {
    super.init(frame: frame)
    addInteraction(press)
  }

  required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

  override func didMoveToWindow() {
    super.didMoveToWindow()
    place()
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    // The outer piece can only be recognized once sizes are laid out
    if wrap { place() }
  }

  /// Where the long press attaches: normally itself; with wrap, the outer piece (card), and it does not receive touches itself; detached when leaving the page. Left alone if already attached correctly.
  private func place() {
    isUserInteractionEnabled = !wrap
    let want: UIView? = !wrap ? self : (window == nil ? nil : card)
    let now: UIView? = host ?? (interactions.contains(where: { $0 === press }) ? self : nil)
    if want === now { return }
    now?.removeInteraction(press)
    host = nil
    guard let want else { return }
    want.addInteraction(press)
    if want !== self { host = want }
  }

  /// The whole row (the layer with a background): this is what gets lifted
  private var card: UIView {
    var v: UIView = superview ?? self
    while let up = v.superview, up.bounds.size == bounds.size, (v.backgroundColor?.cgColor.alpha ?? 0) == 0 { v = up }
    return v
  }

  func contextMenuInteraction(_ interaction: UIContextMenuInteraction, configurationForMenuAtLocation location: CGPoint) -> UIContextMenuConfiguration? {
    let items = items
    guard !items.isEmpty else { return nil }
    return UIContextMenuConfiguration(identifier: nil, previewProvider: nil) { [weak self] _ in
      UIMenu(children: items.compactMap { item in
        guard let id = item["id"] as? String, let title = item["title"] as? String else { return nil }
        let symbol = (item["symbol"] as? String).flatMap { UIImage(systemName: $0) }
        let danger = (item["danger"] as? Bool) ?? false
        return UIAction(title: title, image: symbol, attributes: danger ? .destructive : []) { _ in self?.onMenuPick?(["id": id]) }
      })
    }
  }

  func contextMenuInteraction(_ interaction: UIContextMenuInteraction, configuration: UIContextMenuConfiguration, highlightPreviewForItemWithIdentifier identifier: NSCopying) -> UITargetedPreview? {
    let v = card
    guard v.window != nil else { return nil }
    let p = UIPreviewParameters()
    p.backgroundColor = backing ?? .clear
    p.visiblePath = UIBezierPath(roundedRect: v.bounds, cornerRadius: corner)
    return UITargetedPreview(view: v, parameters: p)
  }
}

@objc(PPMenuManager)
final class PPMenuManager: RCTViewManager {
  override static func requiresMainQueueSetup() -> Bool { true }
  override func view() -> UIView! { PPMenuView(frame: .zero) }
}

@objc(PPMenuButtonView)
final class PPMenuButtonView: UIView {
  /// [{ id, title, sub, symbol, on, danger, disabled }]; ones with children are a group (inline) or one more level on tap
  @objc var items: [NSDictionary] = [] { didSet { if !(oldValue as NSArray).isEqual(to: items) { rebuild() } } }
  /// A small grey line at the top of the menu
  @objc var title: NSString = "" { didSet { if oldValue != title { rebuild() } } }
  @objc var say: NSString = "" { didSet { button.accessibilityLabel = say as String } }
  @objc var off: Bool = false { didSet { button.isEnabled = !off } }
  @objc var onMenuPick: RCTDirectEventBlock?

  private let button = UIButton(type: .custom)

  override init(frame: CGRect) {
    super.init(frame: frame)
    button.showsMenuAsPrimaryAction = true
    if #available(iOS 16.0, *) { button.preferredMenuElementOrder = .fixed } // when it pops up from the bottom, still follows the written order
    addSubview(button)
  }

  required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

  override func layoutSubviews() {
    super.layoutSubviews()
    button.frame = bounds
  }

  private func rebuild() {
    button.menu = UIMenu(title: title as String, children: items.compactMap(element))
  }

  private func element(_ item: NSDictionary) -> UIMenuElement? {
    let title = item["title"] as? String ?? ""
    let sub = item["sub"] as? String
    let symbol = (item["symbol"] as? String).flatMap { UIImage(systemName: $0) }
    if let children = item["children"] as? [NSDictionary] {
      let menu = UIMenu(title: title, image: symbol, options: (item["inline"] as? Bool) == true ? .displayInline : [], children: children.compactMap(element))
      if #available(iOS 16.0, *) { menu.subtitle = sub }
      return menu
    }
    guard let id = item["id"] as? String else { return nil }
    var attributes: UIMenuElement.Attributes = []
    if (item["danger"] as? Bool) == true { attributes.insert(.destructive) }
    if (item["disabled"] as? Bool) == true { attributes.insert(.disabled) }
    let action = UIAction(title: title, image: symbol, attributes: attributes, state: (item["on"] as? Bool) == true ? .on : .off) { [weak self] _ in self?.onMenuPick?(["id": id]) }
    if #available(iOS 16.0, *) { action.subtitle = sub }
    return action
  }
}

@objc(PPMenuButtonManager)
final class PPMenuButtonManager: RCTViewManager {
  override static func requiresMainQueueSetup() -> Bool { true }
  override func view() -> UIView! { PPMenuButtonView(frame: .zero) }
}

@objc(PPHaptics)
final class PPHaptics: NSObject {
  @objc static func requiresMainQueueSetup() -> Bool { false }

  /// Five kinds of haptics (the rules are in src/ui/feel.ts):
  /// select: chosen (the system selection feedback, the lightest); done: a small thing decided (a medium tap); success: a big thing succeeded (the system success);
  /// warn: not allowed (the system warning); error: failed (the system error). The old tap (a light tap) was removed. When the system "touch feedback" is off the system itself does not vibrate.
  @objc(play:)
  func play(_ kind: String) {
    DispatchQueue.main.async {
      switch kind {
      case "select": UISelectionFeedbackGenerator().selectionChanged()
      case "done": UIImpactFeedbackGenerator(style: .medium).impactOccurred()
      case "success": UINotificationFeedbackGenerator().notificationOccurred(.success)
      case "warn": UINotificationFeedbackGenerator().notificationOccurred(.warning)
      case "error": UINotificationFeedbackGenerator().notificationOccurred(.error)
      default: break
      }
    }
  }
}

@objc(PPClipboard)
final class PPClipboard: NSObject {
  @objc static func requiresMainQueueSetup() -> Bool { false }

  /// Put on the system clipboard. Write only, never read: reading the clipboard makes the system show "Allow Paste", which we do not need.
  @objc(copy:)
  func copy(_ text: String) {
    DispatchQueue.main.async { UIPasteboard.general.string = text }
  }
}

@objc(PPNet)
final class PPNet: NSObject {
  @objc static func requiresMainQueueSetup() -> Bool { false }

  private let monitor = NWPathMonitor()
  private let queue = DispatchQueue(label: "com.contrarian.couchship.net")
  private var path: NWPath? // empty until the system first replies: then it cannot be told, and must not be treated as no network

  override init() {
    super.init()
    monitor.pathUpdateHandler = { [weak self] in self?.path = $0 }
    monitor.start(queue: queue)
  }

  deinit { monitor.cancel() }

  /// Whether the phone itself has a network: none = no network, up = network, unknown = cannot tell (the system has not replied yet; the system did not allow CouchShip to use data or Wi-Fi; the kind that must dial first).
  @objc(status:rejecter:)
  func status(_ resolve: @escaping RCTPromiseResolveBlock, rejecter _: @escaping RCTPromiseRejectBlock) {
    queue.async {
      guard let path = self.path else { return resolve("unknown") }
      switch path.status {
      case .satisfied: resolve("up")
      case .unsatisfied: resolve(path.unsatisfiedReason == .notAvailable ? "none" : "unknown")
      default: resolve("unknown")
      }
    }
  }
}
