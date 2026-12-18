// Placeholders inside the mini window and the main window: only what the shell knows (is the
// core there, the counts).
// The "updating" and "can't reach the background" screens are not drawn yet
// ("System and trouble"): one plain line each until they are.

import SwiftUI

struct ShellStatus: View {
    let store: StateStore

    var body: some View {
        switch store.link {
        case .starting:
            Text("shell.connecting")
        case .updating:
            Text("shell.updating").accessibilityIdentifier("updating")
        case .down:
            Text("shell.down").accessibilityIdentifier("down")
        case .up(let s):
            VStack(alignment: .leading, spacing: 6) {
                Text("shell.cards \(s.cards)").accessibilityIdentifier("cards")
                Text("shell.tasks \(s.tasks)")
                Text(verbatim: "core \(s.coreVersion) · v\(s.version)")
                    .font(.system(size: 12))
                    .foregroundStyle(.secondary)
            }
        }
    }
}

