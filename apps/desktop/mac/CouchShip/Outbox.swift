// What was said to a task from this Mac and is not in its conversation yet: the words
// stay in the conversation, at the time they were sent, from the moment “Send” is pressed until the computer's own
// copy comes, whatever page was looked at meanwhile; under them how far they got. The computer here is this Mac: once
// it answers the request it has the words, and while the window works they wait for the step it is on to end.

import Foundation
import Observation

@MainActor @Observable
final class Outbox {
    static let shared = Outbox()

    struct Line: Equatable, Identifiable {
        var id = UUID()
        /// The request's id once the computer answered.
        var msgId: String?
        let text: String
        /// The pictures and files that go with the words, as they are on this Mac.
        var files: [URL] = []
        /// Files alone, no words: the first one's name.
        var file: String? { text.isEmpty ? files.first?.lastPathComponent : nil }
        /// The file the computer could not take: nothing was sent.
        var badFile: String? = nil
        /// When it was sent: where it stands in the conversation.
        let at: Date
        var resume = false
        /// The computer answered: it has the words.
        var received = false
        /// The computer could not be reached at all.
        var broken = false
        /// Since when it waits on a window that is not at work (“Still sending…” at 5 s, “Not sent” at 30 s).
        var waitFrom: Date
        /// The window took it: when that was first seen (the tick stays 3 s).
        var tookAt: Date?
        /// “Run” clicked in Claude's reply: the command, run as it is in the window; the line
        /// shows “! command”, as the conversation will.
        var run: String? = nil
    }

    /// By task, the oldest first.
    private(set) var said: [String: [Line]] = [:]

    /// When words were last sent to a task from here, kept after their line leaves: the
    /// line of a task at work is drawn from that moment until the task shows it took them up ([`EarlyRun`]).
    /// `opening`: the first words of a new task started from here.
    /// `busy`: the task was at work as they were sent: they wait for the step under way, and say so under them.
    struct Sent: Equatable { let at: Date; let opening: Bool; var busy = false }
    private(set) var sent: [String: Sent] = [:]

    /// A new task started from here: its first words count as just sent, from when “Send” was pressed.
    func opened(_ task: String, at: Date) { sent[task] = Sent(at: at, opening: true) }
    /// “Stop” pressed: what was sent no longer draws the line of a task at work.
    func stopped(_ task: String) { sent[task] = nil }

    func of(_ task: String) -> [Line] { (said[task] ?? []) + Self.sample() }

    /// Screenshots: words sent a moment ago that the computer has (`-CouchShipSaid <words>`).
    private static func sample() -> [Line] {
        guard let t = Arg.value("-CouchShipSaid") else { return [] }
        let at = Date().addingTimeInterval(-20)
        return [Line(id: UUID(uuidString: "00000000-0000-0000-0000-000000001205")!, msgId: "sample", text: t, at: at, received: true, waitFrom: at)]
    }
    /// The last words sent; a command (“Run”) is not words and draws nothing of a task at work.
    func last(_ task: String) -> Line? { said[task]?.last { $0.run == nil } }

    /// Sends the words, and the files beside them, to the task's window as one message; the line in the conversation is
    /// there at once.
    @discardableResult
    func send(_ store: StateStore, task: String, text: String, files: [URL] = [], resume: Bool = false, busy: Bool = false) async -> Line {
        let now = Date()
        var s = Line(text: text, files: files, at: now, resume: resume, waitFrom: now)
        said[task, default: []].append(s)
        sent[task] = Sent(at: now, opening: false, busy: busy)
        var a: [String: Any] = ["type": "say", "task_id": task, "text": text]
        if !files.isEmpty { a["files"] = files.map(\.path) }
        if resume { a["resume"] = true }
        let body = try? JSONSerialization.data(withJSONObject: a)
        let r = try? await store.client.action(json: body ?? Data())
        s.msgId = r?["msg_id"] as? String
        s.badFile = r?["file"] as? String
        s.received = s.msgId != nil
        s.broken = s.msgId == nil
        s.waitFrom = Date()
        update(task, s)
        return s
    }

    /// “Run”: the command goes to the task's window (`run`, not words: the window runs it
    /// with Claude's own command tool and gives Claude the command and what it printed). The line is there at once. It
    /// does not draw the line of a task at work: nothing starts until it has run.
    @discardableResult
    func run(_ store: StateStore, task: String, command: String) async -> Line {
        let now = Date()
        var s = Line(text: "! \(command)", at: now, waitFrom: now, run: command)
        said[task, default: []].append(s)
        let body = try? JSONSerialization.data(withJSONObject: ["type": "run", "task_id": task, "command": command])
        let r = try? await store.client.action(json: body ?? Data())
        s.msgId = r?["msg_id"] as? String
        s.received = s.msgId != nil
        s.broken = s.msgId == nil
        s.waitFrom = Date()
        update(task, s)
        return s
    }

    /// Sends the same words again, in its place (a command: runs it again).
    func again(_ store: StateStore, task: String, _ s: Line) {
        drop(task, s.id)
        if let c = s.run { Task { await run(store, task: task, command: c) }; return }
        Task { await send(store, task: task, text: s.text, files: s.files, resume: s.resume) }
    }

    func drop(_ task: String, _ id: UUID) {
        said[task]?.removeAll { $0.id == id }
        if said[task]?.isEmpty == true { said[task] = nil }
    }

    private func update(_ task: String, _ s: Line) {
        guard let i = said[task]?.firstIndex(where: { $0.id == s.id }) else { return }
        said[task]![i] = s
    }

    /// Where each line stands now: a window that stopped working starts its wait over (it takes them as its step ends);
    /// one taken notes when; one the conversation has, its tick shown, leaves.
    func settle(_ task: String, detail: Detail?, busy: Bool, ui: UIState, now: Date = Date()) {
        guard var list = said[task] else { return }
        for i in list.indices {
            if busy { list[i].waitFrom = now }
            if list[i].tookAt == nil, let id = list[i].msgId, ["delivered", "saved"].contains(Said.outcome(of: id, in: ui)) { list[i].tookAt = now }
        }
        list.removeAll { s in
            Self.inConversation(s, detail) && (s.tookAt.map { now.timeIntervalSince($0) >= Self.tick } ?? true)
        }
        said[task] = list.isEmpty ? nil : list
    }

    /// How long “✓ Window got it” stays.
    static let tick: TimeInterval = 3

    /// The computer keeps a second file of the same name as 「photo (2).jpg」: still that file (where the phone took the renamed copy for another file and kept its own one waiting).
    nonisolated static func bare(_ n: String) -> String {
        n.lowercased().replacingOccurrences(of: #" \(\d+\)(\.[^./]*)?$"#, with: "$1", options: .regularExpression)
    }
    nonisolated static func sameFile(_ a: String, _ b: String) -> Bool {
        let x = bare(a), y = bare(b)
        return x == y || x.hasSuffix(y) || y.hasSuffix(x)
    }

    /// The computer's own copy of it is in the conversation: the same words (or file) said for the person since it was sent.
    nonisolated static func inConversation(_ s: Line, _ d: Detail?) -> Bool {
        guard let d else { return false }
        return d.messages.contains { m in
            guard m.who == "you", let w = m.when, w >= s.at.addingTimeInterval(-5) else { return false }
            guard m.text.trimmingCharacters(in: .whitespacesAndNewlines) == s.text else { return false }
            let names = m.images.compactMap(\.name) + m.attachments
            return s.files.allSatisfy { f in names.contains { sameFile($0, f.lastPathComponent) } }
        }
    }
}

/// The line under words sent from here.
enum Receipt: Equatable {
    /// On its way to the computer: the wheel and “Sending…”.
    case sending
    /// Not answered after 5 seconds, or waiting on a window that stopped working: “Still sending…”, not red.
    case slow
    /// The computer has it and the window is at work: “It’ll read this once it finishes what it’s on” (on the last sentence “· sending right away”), no wheel.
    case queued
    /// Not through: red, with “Send again”.
    case unsent
    /// The person stopped the task while it was being woken for these: grey “Stopped. This message wasn’t sent”, with “Send again”.
    case stopped
    /// Nothing under it: taken, or the message box says what to do (the window stopped or is closed).
    case none
    /// A command (“Run”) the computer has: running, a card comes for anything to allow.
    case running
    /// A command that ran: its result went to Claude (a tick, for as long as “The window got it”).
    case ran
    /// A command handed to Claude in words to run (the desktop app fallback): a
    /// tick, “Sent to Claude to run”.
    case ranAsked
    /// A command that did not run: why (`task.run.<key>`), red unless the window is only not open; `again` when clicking
    /// again can help.
    case notRun(String, again: Bool)
    /// A command that ran, but whose result did not go to Claude (the window was stopped on the computer meanwhile): said so in red, what it printed under it, and no “Send again” (it would run it a second time).
    case ranNotHanded

    static let slowAfter: TimeInterval = 5
    static let lostAfter: TimeInterval = 30

    nonisolated static func of(_ s: Outbox.Line, outcome: String?, busy: Bool, now: Date) -> Receipt {
        if s.run != nil { return ofRun(s, outcome: outcome, now: now) }
        // A file (`task.file`): `saved` once the window has it, `queued` in the inbox while the window works, `not_handed`
        // when it could not be given to the window.
        switch outcome {
        case "delivered", "saved", "window_stopped", "window_closed": return .none
        case "queued": return .queued
        case "failed", "not_handed": return .unsent
        // Stopped while it was being woken: grey, not an error, with “Send again”.
        case "stopped": return .stopped
        default: break
        }
        if s.broken { return .unsent }
        if !s.received { return now.timeIntervalSince(s.at) < slowAfter ? .sending : .slow }
        if busy { return .queued }
        let waited = now.timeIntervalSince(s.waitFrom)
        return waited < slowAfter ? .sending : waited < lostAfter ? .slow : .unsent
    }

    /// A command's line. `outcome` is told apart by why for `refused` ([`Said.outcomeWhy`]).
    /// The window does not tell when it starts: once the computer has it, it is running however long it takes.
    nonisolated static func ofRun(_ s: Outbox.Line, outcome: String?, now: Date) -> Receipt {
        switch outcome {
        case "delivered": return .ran
        case "delivered_asked": return .ranAsked
        case "ran_not_handed": return .ranNotHanded
        case let o?:
            // A closed window is not carried on in the background for a command (that takes words of yours); you not
            // allowing it, or the computer's settings, are not helped by clicking again.
            let again = ["refused_no_answer", "failed", "not_handed", "stopped"].contains(o)
            let known = ["window_closed", "window_stopped", "refused_person", "refused_no_answer", "refused_rule", "stopped"]
            return .notRun(known.contains(o) ? o : "failed", again: again)
        case nil: break
        }
        if s.broken { return .unsent }
        if !s.received { return now.timeIntervalSince(s.at) < slowAfter ? .sending : .slow }
        return .running
    }
}

/// “Working” appears the moment send is pressed (the same on the phone, `early.ts`): from the moment words are sent here until the task shows it took them up,
/// the conversation's last line is that of a task at work, its time from the press, and the round button stops. At work,
/// the task's own line takes over with the same time. Twenty seconds without it starting: grey, the wheel still, where
/// it is held up. Not through (red under the words), held for the step under way (`queued`), or over: nothing.
struct EarlyRun: Equatable {
    let from: Date
    /// Where it is held up while it is not at work (`send` `open` `wake` `hand` `start`); nil once it is.
    let step: String?

    static let slowAfter: TimeInterval = 20
    /// Never drawn for longer: something went wrong, and a task is not shown at work for good.
    static let maxAge: TimeInterval = 600

    /// The grey line's key once it has waited twenty seconds without starting.
    func stuck(_ now: Date) -> String? { step.flatMap { now.timeIntervalSince(from) >= Self.slowAfter ? "early.\($0)" : nil } }

    /// The core is this Mac: its times and the press are on the same clock.
    nonisolated static func of(sent: Outbox.Sent?, line: Outbox.Line?, outcome: String?, task: TaskItem?, detail: Detail?, now: Date) -> EarlyRun? {
        // Sent while it was at work: as before, what waits says so under the words (“It’ll read this once it finishes what it’s on ·
        // sending right away”), its own line and time above (the phone's `idle`).
        guard let sent, !sent.busy, now.timeIntervalSince(sent.at) < maxAge else { return nil }
        let from = sent.at
        // It took them up: Claude said something since, or a turn ended (or was stopped) since.
        if let d = detail {
            if d.messages.contains(where: { $0.who == "claude" && ($0.when ?? .distantPast) > from }) { return nil }
            if let t = d.turnDoneAt, t > from { return nil }
            if let t = d.stoppedAt, t > from { return nil }
        }
        if let line {
            if line.broken { return nil }
            if let o = outcome, ["failed", "not_handed", "window_stopped", "window_closed", "queued", "stopped", "ran_not_handed"].contains(o) { return nil }
        }
        let away = ["stopped", "closed", "collapsed"].contains(task?.window ?? "")
        // A turn began since and is over (it was at work, now it is not): done with these words, even with no end written
        // (the window took them and went down).
        if let began = detail?.turnStartedAt, began >= from, task?.busy != true { return nil }
        if task?.busy == true && !away { return EarlyRun(from: from, step: nil) }
        let step: String
        if let line {
            step = !line.received || (outcome == nil && line.file != nil) ? "send" : outcome == nil ? (away ? "wake" : "hand") : "start"
        } else {
            step = sent.opening ? "open" : "start"
        }
        return EarlyRun(from: from, step: step)
    }

    @MainActor static func of(_ taskId: String, ui: UIState, now: Date = Date()) -> EarlyRun? {
        let line = Outbox.shared.last(taskId)
        let outcome = line?.msgId.flatMap { Said.outcome(of: $0, in: ui) }
        return of(sent: Outbox.shared.sent[taskId], line: line, outcome: outcome, task: ui.mini.tasks.first { $0.id == taskId },
                  detail: ui.detail(for: taskId).0, now: now)
    }
}
