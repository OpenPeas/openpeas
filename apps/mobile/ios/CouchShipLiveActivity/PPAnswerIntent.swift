// The "Deny" and "Allow" buttons and single-choice options on the Dynamic Island and Lock Screen card.
// Compiled into both the app and the widget extension: the buttons are drawn in the widget, and after a tap the system runs perform() in the app's process (the LiveActivityIntent rule),
// launching the app in the background if it is not open. The app installs the handler at launch (PPLiveActivity.swift) and passes it to JS, which sends the answer as the Pane's answer.
// These buttons are drawn only when the content is visible (when locked and the person is not recognized there is only "Open"); unlocking is also required before running, as a double safeguard.
// Untested: whether an app launched in the background can connect to the relay in time to send the answer.
import AppIntents
import Foundation

@available(iOS 17.0, *)
public struct PPAnswerIntent: LiveActivityIntent {
  public static var title: LocalizedStringResource = "Answer"
  public static var isDiscoverable: Bool = false
  public static var authenticationPolicy: IntentAuthenticationPolicy = .requiresAuthentication

  /// Only exists in the app process; nil in the widget extension (perform does not run there)
  public static var handler: ((_ pcId: String, _ card: String, _ choice: String, _ label: String) async -> Void)?

  @Parameter(title: "Computer") public var pcId: String
  @Parameter(title: "Card") public var card: String
  @Parameter(title: "Choice") public var choice: String
  @Parameter(title: "Label") public var label: String

  public init() {}

  public init(pcId: String, card: String, choice: String, label: String) {
    self.pcId = pcId
    self.card = card
    self.choice = choice
    self.label = label
  }

  public func perform() async throws -> some IntentResult {
    if let h = Self.handler { await h(pcId, card, choice, label) }
    return .result()
  }
}
