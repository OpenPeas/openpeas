import AppKit
import UserNotifications

// Contacts' notifications on this Mac: someone's sentence, someone asking to be a contact.
// The core lists what is new (`people.ring`,
// only what came in live: what piled up while it slept only counts); here it is shown, unless
// that person is muted or met by my clone, or their conversation is open in front. Answered right on
// the notification (the system's reply box; "Accept", "Decline" on a request); clicked, the main window opens
// on that conversation. Looked at anywhere, its notification goes.

@MainActor
final class PeopleBell {
    static let shared = PeopleBell()
    static let msgCategory = "people.msg"
    static let requestCategory = "people.request"
    static let replyAction = "people.reply"
    static let acceptAction = "people.accept"
    static let declineAction = "people.decline"

    /// Notification id → whose it is, while it is on screen.
    private var shownFor: [String: String] = [:]
    private var told: Set<String> = []
    private var lastHold: Bool?
    private(set) var allowed = true

    /// The categories this registers, kept with the cards' own (AppDelegate.flushCategories).
    var categories: [UNNotificationCategory] {
        let reply = UNTextInputNotificationAction(identifier: Self.replyAction, title: L("p.mac.reply"), options: [],
                                                  textInputButtonTitle: L("p.contactChat.send"), textInputPlaceholder: "")
        return [
            UNNotificationCategory(identifier: Self.msgCategory, actions: [reply], intentIdentifiers: []),
            UNNotificationCategory(identifier: Self.requestCategory, actions: [
                UNNotificationAction(identifier: Self.acceptAction, title: L("p.contacts.accept")),
                UNNotificationAction(identifier: Self.declineAction, title: L("p.contacts.decline"), options: [.destructive]),
            ], intentIdentifiers: []),
        ]
    }

    /// Whether a sentence of this person's rings: not muted, not met by my clone (it answers first),
    /// not their conversation open in front of me.
    nonisolated static func rings(_ r: PeopleRing, person p: Person?, cloneOnline: Bool, openInFront: String?) -> Bool {
        guard r.kind == "msg" else { return true }
        guard let p else { return false }
        if p.muted { return false }
        if cloneOnline && p.tier != "me" { return false }
        return openInFront != r.peer
    }

    /// What it says: who, then the words, "[Photo]" or "[File] name".
    nonisolated static func text(_ r: PeopleRing, person: Person?) -> (title: String, body: String) {
        if r.kind == "request" {
            let who = People.displayName(remark: nil, name: r.name, email: r.email)
            return ("OpenPeas", L("p.contacts.requestTitle %@", who))
        }
        let name = person?.shown ?? "OpenPeas"
        if let t = r.text, !t.isEmpty { return (name, t) }
        if r.file != nil { return (name, r.image ? L("p.contactChat.image") : L("p.contactChat.file %@", r.file ?? "")) }
        return (name, L("p.contactChat.msgFrom %@", name))
    }

    /// New things to ring for, things looked at elsewhere taken away, and the core told whether this
    /// Mac can ring (so my phone holds its pushes while I am here).
    func follow(_ s: PeopleState, store: StateStore, notificationsOn: Bool, cloneOnline: Bool, openInFront: String?) {
        let center = UNUserNotificationCenter.current()
        let can = notificationsOn && allowed
        if lastHold != can {
            lastHold = can
            store.act(["type": "people.hold", "on": can])
        }
        var done: [String] = []
        for r in s.ring where !told.contains(r.id) {
            told.insert(r.id)
            done.append(r.id)
            let p = r.peer.flatMap(s.person)
            guard can, Self.rings(r, person: p, cloneOnline: cloneOnline, openInFront: openInFront) else { continue }
            let t = Self.text(r, person: p)
            let c = UNMutableNotificationContent()
            c.title = t.title
            c.body = t.body
            c.sound = .default
            if r.kind == "request" {
                c.categoryIdentifier = Self.requestCategory
                c.userInfo = ["people_request": r.request ?? ""]
            } else {
                c.categoryIdentifier = Self.msgCategory
                c.userInfo = ["people": r.peer ?? ""]
                // The same person's lines together.
                c.threadIdentifier = "people." + (r.peer ?? "")
            }
            center.add(UNNotificationRequest(identifier: "people." + r.id, content: c, trigger: nil))
            shownFor["people." + r.id] = r.kind == "request" ? "req:" + (r.request ?? "") : r.peer ?? ""
        }
        if !done.isEmpty { store.act(["type": "people.rung", "ids": done]) }
        // Looked at here or on my phone (their number went to 0), a request answered: off the screen.
        let unread = Dictionary(uniqueKeysWithValues: s.contacts.map { ($0.id, $0.unread) })
        let requests = Set(s.requests.map { "req:" + $0.id })
        let gone = shownFor.filter { _, who in who.hasPrefix("req:") ? !requests.contains(who) : (unread[who] ?? 0) == 0 }.map(\.key)
        if !gone.isEmpty {
            center.removeDeliveredNotifications(withIdentifiers: gone)
            gone.forEach { shownFor[$0] = nil }
        }
        if told.count > 500 { told = Set(s.ring.map(\.id)) }
    }

    /// Whether the system lets this app show notifications (asked again when the app comes back).
    func checkAllowed() {
        Task {
            let st = await UNUserNotificationCenter.current().notificationSettings()
            allowed = st.authorizationStatus == .authorized || st.authorizationStatus == .provisional
        }
    }

    /// What a click on a notification carried, read where it came in.
    struct Click: Sendable {
        var peer: String?
        var request: String?
        var action: String
        var text: String?
        nonisolated init(_ r: UNNotificationResponse) {
            let info = r.notification.request.content.userInfo
            peer = info["people"] as? String
            request = info["people_request"] as? String
            action = r.actionIdentifier
            text = (r as? UNTextInputNotificationResponse)?.userText
        }
    }

    /// A notification of these clicked or answered on; false when it is not one of these.
    func clicked(_ c: Click, store: StateStore, open: (String) -> Void) -> Bool {
        if let peer = c.peer {
            if c.action == Self.replyAction {
                let t = (c.text ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
                if !t.isEmpty { store.act(["type": "people.say", "peer": peer, "text": t, "client_id": UUID().uuidString]) }
            } else if c.action != UNNotificationDismissActionIdentifier {
                open(peer)
            }
            return true
        }
        if let req = c.request {
            switch c.action {
            case Self.acceptAction: store.act(["type": "people.request", "id": req, "yes": true])
            case Self.declineAction: store.act(["type": "people.request", "id": req, "yes": false])
            case UNNotificationDismissActionIdentifier: break
            default: open("")
            }
            return true
        }
        return false
    }
}
