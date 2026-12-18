import UIKit

/// The view shown when opening the app (warm glow + icon + name, with a gentle animation).
/// The first frame is identical to LaunchScreen.storyboard (warm glow + icon); then the icon bounces gently and the name floats up;
/// after JS has drawn the first page it calls PPLinks.launchReady, and only then does it fade out once the animation is done, so no blank is shown in between.
/// Duration (it used to be about 1 second, which was too fast):
/// about 2 seconds from the start of the motion to the end: motion about 1.2 seconds (each segment slowed by 1.6x), hold 0.4 seconds, fade out 0.4 seconds. If the app is not ready it keeps waiting and does not close earlier.
final class LaunchView: UIView {
  static let iconSize: CGFloat = 150
  static let iconOffsetY: CGFloat = -40 // how far the icon center is above the screen center; if changed, change LaunchScreen.storyboard too
  private static let drawn: CFTimeInterval = 1.6 // from the start of the motion until it can fade out: motion 1.2 seconds + hold 0.4 seconds
  private static let fade: TimeInterval = 0.4 // fade out

  private(set) static weak var current: LaunchView?

  private let glow = UIImageView(image: UIImage(named: "LaunchGlow"))
  private let tile = UIImageView(image: UIImage(named: "LaunchPeas"))
  private let name = UILabel()
  private var startedAt: CFTimeInterval?
  private var leaving = false

  /// Laid over the whole window
  static func show(in window: UIWindow) {
    let v = LaunchView(frame: window.bounds)
    v.autoresizingMask = [.flexibleWidth, .flexibleHeight]
    window.addSubview(v)
    current = v
    // JS started but never said it has drawn (the first page errored, or the like): step aside after 3 seconds so it does not block
    NotificationCenter.default.addObserver(v, selector: #selector(bundleLoaded), name: Notification.Name("RCTInstanceDidLoadBundle"), object: nil)
  }

  override init(frame: CGRect) {
    super.init(frame: frame)
    backgroundColor = UIColor(named: "BootSplashBackground")
    isAccessibilityElement = true
    accessibilityLabel = "OpenPeas"

    addSubview(glow)
    addSubview(tile)

    name.attributedText = NSAttributedString(string: "OpenPeas", attributes: [
      .font: UIFont.systemFont(ofSize: 44, weight: .bold), .kern: -0.9,
      .foregroundColor: UIColor { $0.userInterfaceStyle == .dark ? .white : UIColor(red: 0x1C / 255, green: 0x1C / 255, blue: 0x1E / 255, alpha: 1) },
    ])
    name.alpha = 0
    addSubview(name)
  }

  required init?(coder: NSCoder) { fatalError() }

  override func layoutSubviews() {
    super.layoutSubviews()
    let c = CGPoint(x: bounds.midX, y: bounds.midY + Self.iconOffsetY)
    glow.bounds.size = glow.image?.size ?? .zero
    glow.center = c
    tile.bounds.size = tile.image?.size ?? .zero
    tile.center = c
    let s = Self.iconSize
    name.bounds.size = name.intrinsicContentSize
    name.center = CGPoint(x: c.x, y: c.y + s / 2 + 22 + name.bounds.height / 2)
  }

  override func didMoveToWindow() {
    super.didMoveToWindow()
    guard window != nil, startedAt == nil else { return }
    startedAt = CACurrentMediaTime()
    if UIAccessibility.isReduceMotionEnabled {
      name.alpha = 1
      return
    }
    layoutIfNeeded()
    // The icon bounces gently
    UIView.animate(withDuration: 0.22, delay: 0.13, options: .curveEaseOut) {
      self.tile.transform = CGAffineTransform(scaleX: 1.05, y: 1.05)
    } completion: { _ in
      UIView.animate(withDuration: 0.64, delay: 0, usingSpringWithDamping: 0.55, initialSpringVelocity: 0) { self.tile.transform = .identity }
    }
    name.transform = CGAffineTransform(translationX: 0, y: 12)
    UIView.animate(withDuration: 0.58, delay: 0.38, options: .curveEaseOut) {
      self.name.alpha = 1
      self.name.transform = .identity
    }
  }

  @objc private func bundleLoaded() {
    DispatchQueue.main.asyncAfter(deadline: .now() + 3) { [weak self] in self?.finish() }
  }

  /// The first page has been drawn: if the animation is done, fade out; if not, wait for it to finish
  func finish() {
    guard !leaving else { return }
    leaving = true
    let left = startedAt.map { max(0, Self.drawn - (CACurrentMediaTime() - $0)) } ?? 0
    UIView.animate(withDuration: Self.fade, delay: left, options: [.curveEaseOut, .beginFromCurrentState]) { self.alpha = 0 } completion: { _ in
      self.removeFromSuperview()
    }
  }
}
