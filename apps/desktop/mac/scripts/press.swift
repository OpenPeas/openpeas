// Presses a button in CouchShip's windows through Accessibility (AXPress), without moving the
// mouse: `press <title>` — waits up to 60 s for a button with that title. For real-window tests.
import ApplicationServices
import AppKit
// `press --type <text>`: puts the text into the first text area instead (the reason box).
let args = Array(CommandLine.arguments.dropFirst())
let typing = args.first == "--type"
// `press --prefix <start>`: a button whose label starts with it (banners read title and note together).
let prefix = args.first == "--prefix"
let title = typing ? "" : prefix ? (args.dropFirst().first ?? "") : (args.first ?? "允许")  // zh-ok: default Chinese Allow button title
let text = typing ? args.dropFirst().joined(separator: " ") : ""
func firstBox(_ e: AXUIElement, _ depth: Int = 0) -> AXUIElement? {
    if depth > 8 { return nil }
    var kids: CFTypeRef?
    AXUIElementCopyAttributeValue(e, kAXChildrenAttribute as CFString, &kids)
    for k in (kids as? [AXUIElement]) ?? [] {
        var r: CFTypeRef?
        AXUIElementCopyAttributeValue(k, kAXRoleAttribute as CFString, &r)
        if (r as? String) == "AXTextArea" || (r as? String) == "AXTextField" { return k }
        if let f = firstBox(k, depth + 1) { return f }
    }
    return nil
}

func find(_ e: AXUIElement, _ depth: Int = 0) -> AXUIElement? {
    if depth > 30 { return nil }
    var role: CFTypeRef?, t: CFTypeRef?, d: CFTypeRef?
    AXUIElementCopyAttributeValue(e, kAXRoleAttribute as CFString, &role)
    AXUIElementCopyAttributeValue(e, kAXTitleAttribute as CFString, &t)
    AXUIElementCopyAttributeValue(e, kAXDescriptionAttribute as CFString, &d)
    if typing {
        var ident: CFTypeRef?
        AXUIElementCopyAttributeValue(e, "AXIdentifier" as CFString, &ident)
        let box = (role as? String) == "AXTextArea" || (role as? String) == "AXTextField"
        // The composer when there is one (its identifier may sit on the scroll view around the
        // text area), else the first text box (the reason box).
        if (ident as? String) == "composer" {
            if box { return e }
            if let inner = firstBox(e) { return inner }
        }
        if box, ProcessInfo.processInfo.environment["PRESS_ANY"] != nil { return e }
    }
    let hit = { (s: String?) -> Bool in guard let s else { return false }; return prefix ? s.hasPrefix(title) : s == title }
    if !typing, (role as? String) == "AXButton", hit(t as? String) || hit(d as? String) { return e }
    var kids: CFTypeRef?
    AXUIElementCopyAttributeValue(e, kAXChildrenAttribute as CFString, &kids)
    for k in (kids as? [AXUIElement]) ?? [] { if let f = find(k, depth + 1) { return f } }
    return nil
}
let deadline = Date().addingTimeInterval(60)
while Date() < deadline {
    for app in NSRunningApplication.runningApplications(withBundleIdentifier: "com.couchship.mac") {
        // From the app itself: the mini window hangs under the menu bar item, not in the window list.
        let a = AXUIElementCreateApplication(app.processIdentifier)
        if typing, ProcessInfo.processInfo.environment["PRESS_ANY"] == nil, find(a) == nil {
            setenv("PRESS_ANY", "1", 1)
        }
        if let b = find(a) {
            if typing {
                AXUIElementSetAttributeValue(b, kAXFocusedAttribute as CFString, kCFBooleanTrue)
                print("type", AXUIElementSetAttributeValue(b, kAXValueAttribute as CFString, text as CFString).rawValue)
            } else {
                print("press", AXUIElementPerformAction(b, kAXPressAction as CFString).rawValue)
            }
            exit(0)
        }
    }
    Thread.sleep(forTimeInterval: 0.5)
}
print("not found"); exit(1)
