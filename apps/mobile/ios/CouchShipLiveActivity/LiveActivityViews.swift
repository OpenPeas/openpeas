// Dynamic Island (collapsed, small circle, long-press to expand) and the Lock Screen card.
// Display rules are the same as apps/mobile/src/liveactivity/view.ts (that one has tests; this follows it): when the app is not open the content is delivered here by the push directly, without going through JS.
// Sizes and margins follow Apple HIG "Live Activities": expanded and Lock Screen cards are 371 wide (6.1-inch screen) and 84 to 160 tall; the first expanded row is 20 from the top and 26 from the sides, the rows below 18 from the sides; the Lock Screen has 14 on all four sides.
import ActivityKit
import SwiftUI
import WidgetKit

// MARK: - Colors

enum LaColor {
  static let orange = Color(hex: 0xF28A24) // logo title bar, outline and checkmark on the Dynamic Island, "Allow"
  /// Solid orange for "Open" and "Allow" (the old orange was too light)
  static let strong = LinearGradient(colors: [Color(hex: 0xFF8A1F), Color(hex: 0xF26A00)], startPoint: .top, endPoint: .bottom)
  static let orangeDeep = Color(hex: 0xE2701A) // outline and checkmark on the light Lock Screen background
  static let yellow = Color(hex: 0xFEBC2E) // count of items waiting for you
  static let green = Color(hex: 0x28C840) // number of running tasks
  static let red = Color(hex: 0xFF5F57)
  // Dynamic Island (black background)
  static let islandSub = Color(hex: 0xA9A49B)
  static let islandCmd = Color(hex: 0xCFCAC0)
  static let islandButton = Color(hex: 0x4A4844)
  static let islandError = Color(hex: 0xFF8A84)
  // Lock Screen card (light background)
  static let cardBg = Color(hex: 0xFAF8F3)
  static let cardText = Color(hex: 0x1D1C1A)
  static let cardSub = Color(hex: 0x6E6B65)
  static let cardButton = Color(hex: 0xF0ECE5)
  static let cardError = Color(hex: 0xD93A2F)
}

extension Color {
  init(hex: UInt32) {
    self.init(red: Double((hex >> 16) & 0xFF) / 255, green: Double((hex >> 8) & 0xFF) / 255, blue: Double(hex & 0xFF) / 255)
  }
}

// MARK: - Logo: the app icon without the white background (a small orange-outlined window, an orange title bar with red, yellow and green dots, and a checkmark inside)

struct LaLogo: View {
  var size: CGFloat
  var onDark: Bool
  var body: some View {
    Canvas { ctx, sz in
      let s = sz.width / 1024 // same coordinates as assets/icon/openpeas/build.py; at this size the glass effect cannot be drawn, so only the base, two peas and the pod are kept
      let box = CGRect(x: 0, y: 0, width: 1024 * s, height: 1024 * s)
      func fill(_ c: GraphicsContext, _ p: Path, _ a: UInt32, _ b: UInt32, _ y0: CGFloat, _ y1: CGFloat) {
        c.fill(p, with: .linearGradient(Gradient(colors: [Self.rgb(a), Self.rgb(b)]), startPoint: CGPoint(x: 0, y: y0 * s), endPoint: CGPoint(x: 0, y: y1 * s)))
      }
      func pea(_ x: CGFloat) -> Path { Path(ellipseIn: CGRect(x: (x - 240) * s, y: 206 * s, width: 480 * s, height: 480 * s)) }
      ctx.clip(to: Path(roundedRect: box, cornerRadius: 229 * s, style: .continuous))
      fill(ctx, Path(box), 0x27B95B, 0x07623A, 0, 1024)
      fill(ctx, pea(359), 0xC2F87A, 0x5CC73E, 206, 686)
      fill(ctx, pea(665), 0xFFF07A, 0xFFC41A, 206, 686)
      var both = ctx
      both.clip(to: pea(665))
      fill(both, pea(359), 0xE6EC48, 0xBFD01C, 206, 686)
      var pod = Path()
      pod.move(to: CGPoint(x: -60 * s, y: 384 * s))
      pod.addCurve(to: CGPoint(x: 1084 * s, y: 384 * s), control1: CGPoint(x: 300 * s, y: 805 * s), control2: CGPoint(x: 724 * s, y: 805 * s))
      pod.addLine(to: CGPoint(x: 1084 * s, y: 1100 * s))
      pod.addLine(to: CGPoint(x: -60 * s, y: 1100 * s))
      pod.closeSubpath()
      fill(ctx, pod, 0x9BEA62, 0x42B437, 400, 1000)
    }
    .frame(width: size, height: size)
    .accessibilityLabel("OpenPeas")
  }

  private static func rgb(_ v: UInt32) -> Color {
    Color(red: Double(v >> 16 & 255) / 255, green: Double(v >> 8 & 255) / 255, blue: Double(v & 255) / 255)
  }
}

// MARK: - Text (Localizable.strings is generated from the app's i18n by scripts/gen_live_activity_strings.py, the same wording as the app)

enum L {
  static func t(_ key: String, _ args: [String: String] = [:]) -> String {
    var key = key
    if let n = args["n"], n == "1" {
      let one = NSLocalizedString("\(key)_one", tableName: "Localizable", bundle: .main, value: "\u{0}", comment: "")
      if one != "\u{0}" { key = "\(key)_one" }
    }
    var s = NSLocalizedString(key, tableName: "Localizable", bundle: .main, value: key, comment: "")
    for (k, v) in args { s = s.replacingOccurrences(of: "{{\(k)}}", with: v) }
    return s
  }
}

// MARK: - Display rules (same as view.ts)

struct LaButton: Hashable {
  enum Kind { case deny, allow, option, open }
  var id: String
  var label: String
  var kind: Kind
}

struct LaModel {
  let s: PPActivityAttributes.ContentState
  let now: Date

  var paneURL: URL { URL(string: "couchship://la/pane")! }
  /// Tap the Dynamic Island or blank space on the card: just open the app, staying on the page it was on
  var backURL: URL { URL(string: "couchship://la/back")! }
  /// "Open" when only tasks are running: the Tasks page, where all running tasks are listed
  var tasksURL: URL { URL(string: "couchship://la/tasks")! }
  func openURL(_ top: PPLaTop) -> URL {
    let id = top.pc_id.isEmpty ? top.task_id : "\(top.pc_id)::\(top.task_id)"
    let enc = id.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? id
    return URL(string: "couchship://la/task?id=\(enc)")!
  }

  var waiting: Bool { s.w > 0 }
  var top: PPLaTop? { s.plain ? s.top : nil }
  var ui: PPLaUi? { if let u = s.ui, let t = top, u.card == t.card { return u } else { return nil } }

  /// Tool names written for people (same as toolName in the phone's ui/fmt.ts): "mcp__github__create_pull_request" becomes "github: create pull request".
  static func toolName(_ tool: String) -> String {
    guard tool.hasPrefix("mcp__"), let r = tool.dropFirst(5).range(of: "__") else { return tool }
    let s = tool.dropFirst(5)
    return (s[..<r.lowerBound] + ": " + s[r.upperBound...]).replacingOccurrences(of: "_", with: " ")
  }

  /// The date prefix before a project name is dropped (same as shortProject in the phone's ui/fmt.ts): "261105-PocketPane" becomes "PocketPane".
  static func shortProject(_ p: String?) -> String {
    (p ?? "").replacingOccurrences(of: "^[0-9]{6,8}[-_ ]+(?=\\S)", with: "", options: .regularExpression)
  }

  func desc(_ top: PPLaTop) -> String {
    switch top.k {
    case "cmd": return top.t.map { L.t("pane.runCommandTitle", ["title": $0]) } ?? L.t("pane.runOneCommand")
    case "web": return L.t("pane.readWeb")
    case "tool": return L.t("pane.useTool", ["tool": LaModel.toolName(top.t ?? "")])
    case "edit": return L.t("pane.editFile", ["file": top.t ?? ""])
    case "question": return top.t ?? ""
    case "plan": return L.t("pane.planTitle", ["title": top.t ?? ""])
    case "merge":
      // No branch name on screen: "Done, N files changed, waiting for your confirmation".
      if let f = top.f { return L.t("pane.mergeShort", ["n": "\(f)"]) }
      return top.t ?? ""
    case "release": return L.t("pane.releaseTitle", ["project": LaModel.shortProject(top.t)])
    default: return L.t("pane.unknownCard")
    }
  }

  func buttons(_ top: PPLaTop) -> [LaButton] {
    if top.act == "allow" { return [LaButton(id: "deny", label: L.t("pane.deny"), kind: .deny), LaButton(id: "allow", label: L.t("pane.allow"), kind: .allow)] }
    if top.act == "options", let o = top.opts, !o.isEmpty { return o.map { LaButton(id: $0.id, label: $0.label, kind: .option) } }
    return [LaButton(id: "open", label: L.t("la.open"), kind: .open)]
  }

  /// The offline half-sentence; when plaintext is turned off the computer name is not written (same as offParts in view.ts)
  func offNames() -> [String] {
    guard let off = s.off, !off.isEmpty else { return [] }
    if !s.plain { return [L.t("la.offline")] }
    return off.map { $0 == "*" ? L.t("la.offline") : L.t("la.offlineNamed", ["name": $0]) }
  }
  /// Locked: write only "computer offline", not which one (same as lockedLines in view.ts)
  var offLocked: String? { (s.off ?? []).isEmpty ? nil : L.t("la.offline") }

  func since(_ top: PPLaTop) -> Date { Date(timeIntervalSince1970: min(top.since, now.timeIntervalSince1970)) }

  // When the task name has been blanked out (looks like a key), write "a task" (same as taskName in view.ts)
  func taskName(_ top: PPLaTop) -> String {
    let t = top.task.trimmingCharacters(in: .whitespaces)
    return t.isEmpty ? L.t("la.untitledTask") : top.task
  }
  func title(_ top: PPLaTop) -> String { top.pc.map { "\(taskName(top)) · \($0)" } ?? taskName(top) }

  /// The hint shown after a tap
  func notice(_ top: PPLaTop) -> (text: String, error: Bool)? {
    guard let u = ui else { return nil }
    let c = u.c ?? ""
    switch u.s {
    case "sending": return (L.t("pane.sending", ["choice": c]), false)
    case "queued": return (L.t("pane.queued", ["choice": c]), false)
    case "failed": return (L.t("pane.failed"), true)
    case "expired": return (L.t("pane.expired"), false)
    case "handled": return (L.t("pane.handledOnPc", ["title": u.title ?? desc(top)]), false)
    default: return nil
    }
  }
}

// MARK: - What time it was asked

/// Write what time it was asked, not how long it has been waiting (writing "waited 6 hours" puts endless pressure and guilt on people).
struct AskedAt: View {
  let since: Date
  let color: Color
  var body: some View {
    Text(since, style: .time).font(.system(size: 13)).monospacedDigit().lineLimit(1).foregroundStyle(color)
  }
}

// MARK: - Collapsed, small circle

struct CompactTrailing: View {
  let s: PPActivityAttributes.ContentState
  var body: some View {
    if s.w > 0 {
      Text("\(s.w)").font(.system(size: 16, weight: .bold)).foregroundStyle(LaColor.yellow).monospacedDigit()
    } else {
      HStack(spacing: 3) {
        Circle().fill(LaColor.green).frame(width: 6, height: 6)
        Text("\(s.r)").font(.system(size: 16, weight: .bold)).foregroundStyle(LaColor.green).monospacedDigit()
      }
    }
  }
}

// MARK: - Buttons in the expanded view and Lock Screen card

struct LaButtonsRow: View {
  let model: LaModel
  let top: PPLaTop
  let onDark: Bool
  var body: some View {
    let list = model.buttons(top)
    HStack(spacing: 8) {
      ForEach(list, id: \.self) { b in
        if b.kind == .open {
          Link(destination: model.openURL(top)) { pill(b) }
        } else if #available(iOS 17.0, *) {
          Button(intent: PPAnswerIntent(pcId: top.pc_id, card: top.card, choice: b.id, label: b.label)) { pill(b) }
            .buttonStyle(.plain)
        }
      }
    }
  }

  func pill(_ b: LaButton) -> some View {
    let primary = b.kind == .allow
    return Text(b.label)
      .font(.system(size: 17, weight: primary ? .bold : .semibold))
      .lineLimit(1)
      .minimumScaleFactor(0.8)
      .frame(maxWidth: .infinity, minHeight: 40, maxHeight: 40)
      .foregroundStyle(primary ? LaColor.cardText : (onDark ? Color.white : LaColor.cardText))
      .background(Capsule().fill(primary ? AnyShapeStyle(LaColor.strong) : AnyShapeStyle(onDark ? LaColor.islandButton : LaColor.cardButton)))
  }
}

/// Rows 2 to 4 (description, command, buttons or hint), used by the expanded Dynamic Island.
/// The "N more · M running" line at the bottom is gone, giving the space to content: description and command together can take three lines (the description first, the command gets what is left).
/// Expanded height is at most 160 (the system limit; anything beyond is cut off): the text block is at most 54, buttons 40, then lifted up another 4; a little more height and with three lines of text the bottom of the buttons gets cut off (seen in the simulator).
struct LaBody: View {
  let model: LaModel
  let top: PPLaTop
  let onDark: Bool
  var sub: Color { onDark ? LaColor.islandSub : LaColor.cardSub }
  var body: some View {
    let notice = model.notice(top)
    let failed = notice?.error == true
    let cmd = top.k == "cmd" && (notice == nil || failed) ? (top.cmd ?? "") : ""
    VStack(alignment: .leading, spacing: 6) {
      VStack(alignment: .leading, spacing: 2) {
        Text(model.desc(top))
          .font(.system(size: 15, weight: .semibold))
          .lineLimit(failed ? 1 : cmd.isEmpty ? 3 : 2)
          .truncationMode(.tail)
          .foregroundStyle(onDark ? Color.white : LaColor.cardText)
          .layoutPriority(1)
        if !cmd.isEmpty { cmdLine(cmd, lines: failed ? 1 : 2) }
        // Not delivered: the hint goes under the description, and the buttons come back
        if failed, let n = notice {
          Text(n.text).font(.system(size: 13)).foregroundStyle(onDark ? LaColor.islandError : LaColor.cardError).lineLimit(1).layoutPriority(1)
        }
      }
      .frame(maxWidth: .infinity, maxHeight: 54, alignment: .topLeading)
      .fixedSize(horizontal: false, vertical: true)
      if let n = notice, !failed {
        // The hint takes the place of the buttons, same height
        HStack(spacing: 8) {
          // A spinner does not animate in a widget (the view is static), so use a static arrow to stand for "sending"
          if model.ui?.s == "sending" { Image(systemName: "arrow.up.circle").font(.system(size: 14)).foregroundStyle(sub) }
          Text(n.text).font(.system(size: 14)).lineLimit(1).foregroundStyle(onDark ? LaColor.islandCmd : LaColor.cardSub)
        }
        .frame(maxWidth: .infinity, minHeight: 40)
      } else {
        LaButtonsRow(model: model, top: top, onDark: onDark)
      }
    }
    .padding(.top, -4)
  }

  @ViewBuilder func cmdLine(_ cmd: String, lines: Int) -> some View {
    let t = Text(cmd).font(.system(size: 12, design: .monospaced)).lineLimit(lines).truncationMode(.tail)
    if onDark {
      t.foregroundStyle(LaColor.islandCmd)
    } else {
      t.foregroundStyle(LaColor.cardText).padding(.horizontal, 8).frame(maxWidth: .infinity, minHeight: 22, alignment: .leading)
        .background(RoundedRectangle(cornerRadius: 8).fill(LaColor.cardButton))
    }
  }
}

/// Only tasks running
struct RunningOnly: View {
  let model: LaModel
  let onDark: Bool
  var body: some View {
    VStack(alignment: .leading, spacing: 4) {
      HStack(spacing: 8) {
        Circle().fill(LaColor.green).frame(width: 8, height: 8)
        Text(L.t("la.tasksRunning", ["n": "\(model.s.r)"]))
          .font(.system(size: onDark ? 15 : 18, weight: onDark ? .semibold : .bold))
          .foregroundStyle(onDark ? LaColor.green : LaColor.cardText)
      }
      if model.s.plain, let name = model.s.latest {
        Text(name).font(.system(size: onDark ? 13 : 14)).foregroundStyle(onDark ? LaColor.islandCmd : LaColor.cardSub).lineLimit(1)
          .padding(.leading, onDark ? 0 : 16)
      }
      let off = model.offNames()
      if !off.isEmpty {
        Text(off.joined(separator: " · ")).font(.system(size: 12)).foregroundStyle(onDark ? LaColor.islandSub : LaColor.cardSub).lineLimit(1)
      }
    }
  }
}

/// Locked (person not yet recognized) or plaintext turned off: write only the count, and the button is only "Open"
struct CountsOnly: View {
  let model: LaModel
  let onDark: Bool
  /// The Dynamic Island expanded view already has the logo at the top left (ExpandedLeading), so a second one is not drawn here (two were seen in the simulator)
  var showLogo = true
  var body: some View {
    VStack(alignment: .leading, spacing: 12) {
      HStack(spacing: 10) {
        if showLogo { LaLogo(size: 24, onDark: onDark) }
        if model.s.w > 0 {
          Text(L.t("la.needYou", ["n": "\(model.s.w)"])).font(.system(size: 22, weight: .bold)).foregroundStyle(onDark ? Color.white : LaColor.cardText)
        }
        if model.s.r > 0 {
          if model.s.w > 0 {
            Text(L.t("la.running", ["n": "\(model.s.r)"])).font(.system(size: 15)).foregroundStyle(onDark ? LaColor.islandSub : LaColor.cardSub)
          } else {
            HStack(spacing: 8) {
              Circle().fill(LaColor.green).frame(width: 8, height: 8)
              Text(L.t("la.running", ["n": "\(model.s.r)"])).font(.system(size: 18, weight: .bold)).foregroundStyle(onDark ? Color.white : LaColor.cardText)
            }
          }
        }
        Spacer(minLength: 0)
      }
      // Locked and plaintext-off both use this one: when the computer is offline write only "computer offline", not which one
      if let off = model.offLocked {
        Text(off).font(.system(size: 13)).foregroundStyle(onDark ? LaColor.islandSub : LaColor.cardSub)
      }
      if model.s.w > 0 {
        // "Open": a locked phone unlocks first (system behavior), then goes to the Pane; when locked we do not know which item, and it should not be in the link either
        Link(destination: model.paneURL) {
          Text(L.t("la.open")).font(.system(size: 15, weight: .medium))
            .frame(maxWidth: .infinity, minHeight: 36)
            .foregroundStyle(onDark ? Color.white : LaColor.cardText)
            .background(Capsule().fill(onDark ? LaColor.islandButton : LaColor.cardButton))
        }
      }
    }
  }
}

// MARK: - Lock Screen card

/// Lock Screen card: a translucent background that shows the wallpaper, the count on the left, a bright orange "Open" on the right.
/// It only ever writes the count and "Open": on a real device (iPhone 16 Pro Max, iOS 26.6.2), while locked and Face ID has not yet recognized the person,
/// the system does not give .privacy and the card still shows the task name and description (verified on a real device). So the Lock Screen does not rely on the system to hide things; it simply carries no content;
/// all the content is only in the long-press expanded Dynamic Island (which is only available on the unlocked screen).
struct LockScreenView: View {
  let s: PPActivityAttributes.ContentState
  @Environment(\.colorScheme) private var scheme
  @Environment(\.isLuminanceReduced) private var dimmed // always-on display: the background dims, so the text must be white
  private var dark: Bool { scheme == .dark || dimmed }
  private var text: Color { dark ? .white : LaColor.cardText }
  private var sub: Color { dark ? .white.opacity(0.68) : LaColor.cardText.opacity(0.62) }

  var body: some View {
    let model = LaModel(s: s, now: Date())
    VStack(alignment: .leading, spacing: 6) {
      HStack(spacing: 8) {
        LaLogo(size: 24, onDark: dark)
        Text(verbatim: "OpenPeas").font(.system(size: 14, weight: .semibold)).foregroundStyle(sub)
        Spacer(minLength: 8)
        if let off = model.offLocked {
          Text(off).font(.system(size: 14, weight: .medium)).foregroundStyle(sub)
        } else if s.w > 0, s.r > 0 {
          HStack(spacing: 6) {
            runningDot(7)
            Text(L.t("la.running", ["n": "\(s.r)"])).font(.system(size: 14, weight: .medium)).foregroundStyle(sub)
          }
        }
      }
      HStack(alignment: .center, spacing: 12) {
        if s.w > 0 {
          headline(L.t("la.needYou", ["n": "\(s.w)"]))
        } else {
          HStack(alignment: .center, spacing: 10) {
            runningDot(11)
            headline(L.t("la.running", ["n": "\(s.r)"]))
          }
        }
        Spacer(minLength: 0)
        // "Open": a locked phone unlocks first (system behavior). With items waiting for you it goes to the home page; with only running tasks it also goes to the Tasks page (before, there was no button when only tasks were running). When locked we do not know which item, and it should not be in the link either
        Link(destination: s.w > 0 ? model.paneURL : model.tasksURL) { openPill }
      }
    }
    .lineLimit(1)
    .padding(.horizontal, 18)
    .padding(.top, 15)
    .padding(.bottom, 16)
    // The background and the text are drawn together here: before, the background was left to the system's activityBackgroundTint and the text was computed from the environment,
    // and when the always-on display had just lit up the two did not match, giving white text on a white background. Now one dark flag decides both, so they always match; the system background is set to transparent.
    .frame(maxWidth: .infinity, alignment: .leading)
    .background(dark ? Color(hex: 0x1C1C1E) : Color.white)
    .widgetURL(model.backURL)
    // A clean white card: opaque, the same white as the cards in the app (the same dark gray in dark mode).
    // For the system's own prompt ("Keep allowing Live Activities?") the button background follows the system's, and the text uses the CouchShip orange.
    .activityBackgroundTint(Color.clear)
    .activitySystemActionForegroundColor(dark ? LaColor.orange : LaColor.orangeDeep)
  }

  private func headline(_ line: String) -> some View {
    Text(line).font(.system(size: 24, weight: .bold)).monospacedDigit().foregroundStyle(text).minimumScaleFactor(0.7).contentTransition(.numericText())
  }

  /// A solid green dot, with no glow around it
  private func runningDot(_ d: CGFloat) -> some View {
    Circle().fill(LaColor.green).frame(width: d, height: d)
  }

  private var openPill: some View {
    Text(L.t("la.open"))
      .font(.system(size: 17, weight: .bold))
      .foregroundStyle(LaColor.cardText)
      .padding(.horizontal, 24)
      .frame(minWidth: 92, minHeight: 46)
      // Same as the solid orange primary button in the app, with no stroke highlight or drop shadow
      .background(Capsule().fill(LaColor.strong))
  }
}

// MARK: - Dynamic Island

@available(iOS 17.2, *)
struct CouchShipLiveActivityWidget: Widget {
  var body: some WidgetConfiguration {
    ActivityConfiguration(for: PPActivityAttributes.self) { ctx in
      LockScreenView(s: ctx.state)
    } dynamicIsland: { ctx in
      let s = ctx.state
      let model = LaModel(s: s, now: Date())
      return DynamicIsland {
        DynamicIslandExpandedRegion(.leading) {
          // Left of row 1: the logo and the task name (about 5 characters, truncated if longer), next to the camera
          ExpandedLeading(model: model)
        }
        DynamicIslandExpandedRegion(.trailing) {
          ExpandedTrailing(model: model)
        }
        DynamicIslandExpandedRegion(.bottom) {
          ExpandedBottom(model: model)
        }
      } compactLeading: {
        LaLogo(size: 20, onDark: true)
      } compactTrailing: {
        CompactTrailing(s: s)
      } minimal: {
        // Other apps also use the Dynamic Island: put the count when something is waiting for you, and a green dot plus the number when only tasks are running
        CompactTrailing(s: s)
      }
      .widgetURL(model.backURL)
      .keylineTint(LaColor.orange)
      .contentMargins(.horizontal, 18, for: .expanded)
    }
  }
}

struct ExpandedLeading: View {
  let model: LaModel
  @Environment(\.redactionReasons) private var redaction
  var body: some View {
    HStack(spacing: 6) {
      LaLogo(size: 18, onDark: true)
      if !redaction.contains(.privacy), let top = model.top {
        Text(model.taskName(top)).font(.system(size: 13, weight: .semibold)).lineLimit(1).truncationMode(.tail).foregroundStyle(.white)
      }
    }
    .padding(.leading, 8)
    .padding(.top, 2)
  }
}

struct ExpandedTrailing: View {
  let model: LaModel
  @Environment(\.redactionReasons) private var redaction
  var body: some View {
    if !redaction.contains(.privacy), let top = model.top {
      Group {
        // The computer being offline matters more than what time it was asked: after a tap it has to wait for the computer to come back before being delivered
        if let off = model.offNames().first {
          Text(off).font(.system(size: 13)).lineLimit(1).minimumScaleFactor(0.8).foregroundStyle(LaColor.islandSub)
        } else {
          AskedAt(since: model.since(top), color: LaColor.islandSub)
        }
      }
      .padding(.trailing, 8).padding(.top, 2)
    }
  }
}

struct ExpandedBottom: View {
  let model: LaModel
  @Environment(\.redactionReasons) private var redaction
  var body: some View {
    let locked = redaction.contains(.privacy)
    if locked || (model.top == nil && model.s.w > 0) {
      CountsOnly(model: model, onDark: true, showLogo: false)
    } else if let top = model.top {
      LaBody(model: model, top: top, onDark: true)
    } else {
      RunningOnly(model: model, onDark: true)
    }
  }
}
