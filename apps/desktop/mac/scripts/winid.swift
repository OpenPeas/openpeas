// Prints the window numbers of an app's on-screen windows, biggest first: `winid <owner name>`.
// For `screencapture -l` (only CouchShip's windows in the screenshots).
import CoreGraphics
import Foundation
// `winid <pid>` matches that process only (several CouchShip copies may be open at once).
let owner = CommandLine.arguments.dropFirst().first ?? "CouchShip"
let pid = Int(owner)
let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly], kCGNullWindowID) as? [[String: Any]] ?? []
let mine = list.filter {
    (pid != nil ? ($0[kCGWindowOwnerPID as String] as? Int) == pid : ($0[kCGWindowOwnerName as String] as? String) == owner)
        && ($0[kCGWindowLayer as String] as? Int ?? 0) < 1000
}
let sized = mine.compactMap { w -> (Int, Double, Int)? in
    guard let n = w[kCGWindowNumber as String] as? Int, let b = w[kCGWindowBounds as String] as? [String: Double] else { return nil }
    return (n, (b["Width"] ?? 0) * (b["Height"] ?? 0), w[kCGWindowLayer as String] as? Int ?? 0)
}.filter { $0.1 > 40 * 40 }.sorted { $0.1 > $1.1 }
for s in sized { print(s.0, Int(s.1), s.2) }
