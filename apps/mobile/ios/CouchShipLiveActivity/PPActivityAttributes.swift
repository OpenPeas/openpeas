// Data for the Dynamic Island and Lock Screen Live Activity (compiled into both the app and the widget extension).
// The ContentState field names are the LaState of apps/mobile/src/liveactivity/state.ts, and also the shape of content-state in the push.
// Change all three together.
import Foundation
#if canImport(ActivityKit)
import ActivityKit
#endif

public struct PPLaTop: Codable, Hashable {
  public var pc_id: String
  public var card: String
  public var task_id: String
  public var task: String
  public var pc: String?
  public var since: Double
  public var k: String // cmd web tool edit question plan merge release other
  public var t: String?
  public var n: Int?
  public var f: Int?
  public var cmd: String?
  public var act: String // allow options open
  public var opts: [PPLaOption]?
}

public struct PPLaOption: Codable, Hashable {
  public var id: String
  public var label: String
}

public struct PPLaUi: Codable, Hashable {
  public var s: String // sending queued failed expired handled
  public var card: String
  public var c: String?
  public var title: String?
}

#if canImport(ActivityKit)
@available(iOS 16.1, *)
public struct PPActivityAttributes: ActivityAttributes {
  public struct ContentState: Codable, Hashable {
    public var v: Int
    public var w: Int
    public var r: Int
    public var plain: Bool
    public var top: PPLaTop?
    public var latest: String?
    public var off: [String]?
    public var ui: PPLaUi?
  }
  public init() {}
}
#endif
