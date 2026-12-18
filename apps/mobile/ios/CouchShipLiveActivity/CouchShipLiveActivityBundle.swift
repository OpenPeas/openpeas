// Entry point of the widget extension: it contains only the Dynamic Island and Lock Screen Live Activity. The extension requires iOS 17.2 or later; the app itself stays at 15.1.
import SwiftUI
import WidgetKit

@main
struct CouchShipLiveActivityBundle: WidgetBundle {
  var body: some Widget {
    CouchShipLiveActivityWidget()
  }
}
