// CouchShip for Mac: a menu bar app; its windows are AppKit's, made in
// AppDelegate, so the SwiftUI scene is only the settings placeholder the app type needs.

import SwiftUI

@main
struct CouchShipApp: App {
    @NSApplicationDelegateAdaptor(AppDelegate.self) var delegate

    var body: some Scene {
        Settings { EmptyView() }
    }
}
