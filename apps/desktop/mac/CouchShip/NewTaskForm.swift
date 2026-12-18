// The new task form: which project, what to say, the permission tier (official auto turns “Plan first” off),
// own branch (only in a git folder), plan first, model and effort (the computer's own when not
// picked). What it sends is the phone's `task.new`.

import Foundation

/// The suggestion a new task comes from (“Today”“Start”): what the core needs to record it.
struct DailyRef: Equatable {
    var batch: String
    var item: String
    var key: String
}

/// What “Start” fills the page with; nothing is sent until “Send”.
struct NewTaskDraft: Equatable {
    var text: String
    var project: String?
    var daily: DailyRef?
}

struct NewTaskForm: Equatable {
    var project: String?
    var text = ""
    /// Auto (official) unless the person picked another.
    private(set) var tier = "official"
    /// The person picked the tier themselves (here or on an earlier task): only then is it carried
    /// over to the next one, so a tier sent only because it was the old default (Ask every time) is not.
    private(set) var tierPicked = false
    /// Claude Code's own permission mode picked on this page (the five modes are
    /// Claude Code's, nothing of ours); nil = as the person last had it on this computer, else Auto.
    var mode: String?
    var worktree = true
    var planFirst = false
    var model: String?
    var effort: String?
    /// The helper picked on this page (`--agent`); nil = None.
    var agent: String?
    /// “Use Chrome” switched on this page; nil = off (not as last time).
    var chrome: Bool?
    /// Files picked beside the words (2026-12-02): the core puts them into the project's inbox
    /// before it starts the task, and says in the words where they are.
    var files: [URL] = []
    /// Set when the page was opened from a suggestion's “Start”.
    var daily: DailyRef?

    init() {}

    init(draft d: NewTaskDraft) {
        text = d.text
        project = d.project
        daily = d.daily
    }

    var planAllowed: Bool { tier != "official" }

    /// Claude Code's five modes, in its picker's order, then its sixth, Don't ask
    /// (in the command line, not in the desktop app's picker; only what was allowed beforehand runs).
    static let modes = ["auto", "default", "acceptEdits", "plan", "bypassPermissions", "dontAsk"]

    /// The mode shown and sent: picked here, else the computer's (`computer.new_task_mode`), else Auto.
    func shownMode(_ s: UIState) -> String {
        if let m = mode, Self.modes.contains(m) { return m }
        if let m = s.mini.computer.newTaskMode, Self.modes.contains(m) { return m }
        return "auto"
    }

    /// The mode of a task: what its window says; from an older core, told from the old tier.
    static func mode(of t: TaskItem) -> String {
        if let m = t.mode, modes.contains(m) { return m }
        return t.tier == "official" ? "auto" : "default"
    }

    // ------------------------------------------------------------ the last options sent

    static let lastKey = "couchship.newtask.last"

    /// Keeps how this one was sent (the main window and the mini window alike), so the next new
    /// task starts the same way, also after CouchShip restarts (“Default: same as last time”).
    /// The model and effort are kept by the core instead, for the phones too (2026-12-05).
    func remember(_ d: UserDefaults = .standard) {
        var v: [String: Any] = ["worktree": worktree, "plan_first": planFirst]
        // The tier sent this time, picked or not: the next one starts the same.
        v["tier"] = tier
        v["tier_picked"] = true
        if let project { v["project"] = project }
        d.set(v, forKey: Self.lastKey)
    }

    /// A form with the last options sent; a tier never sent starts at “Official auto”.
    static func last(_ d: UserDefaults = .standard) -> NewTaskForm {
        var f = NewTaskForm()
        guard let v = d.dictionary(forKey: lastKey) else { return f }
        if v["tier_picked"] as? Bool == true, let t = v["tier"] as? String, ["ask", "auto", "official"].contains(t) { f.setTier(t) }
        if let w = v["worktree"] as? Bool { f.worktree = w }
        if let p = v["plan_first"] as? Bool { f.planFirst = p && f.planAllowed }
        f.project = v["project"] as? String
        return f
    }

    // ------------------------------------------------------------ words not sent yet

    static let wordsKey = "couchship.newtask.words"

    /// Keeps what is half written in the main window, with its project: going to another page, or
    /// closing CouchShip, loses nothing (no “Cancel” any more). Sent: nothing kept.
    func keepWords(_ d: UserDefaults = .standard) {
        guard daily == nil else { return }
        if text.isEmpty { d.removeObject(forKey: Self.wordsKey) } else {
            var v = ["text": text]
            v["project"] = project
            d.set(v, forKey: Self.wordsKey)
        }
    }

    /// The page as it opens: the last options sent, and the words left unsent.
    static func open(_ d: UserDefaults = .standard) -> NewTaskForm {
        var f = last(d)
        guard let v = d.dictionary(forKey: wordsKey), let t = v["text"] as? String else { return f }
        f.text = t
        if let p = v["project"] as? String { f.project = p }
        return f
    }

    /// Puts files beside the words, each once; what could not be taken is said (a folder, over the
    /// core's 100 MB).
    mutating func add(_ urls: [URL]) -> String? { Picked.add(urls, to: &files) }

    mutating func setTier(_ t: String) {
        tier = t
        tierPicked = true
        if t == "official" { planFirst = false }
    }

    /// The tier of another form, picked or not as it was there (the mini window's “Start”).
    mutating func takeTier(of f: NewTaskForm) {
        tier = f.tier
        tierPicked = f.tierPicked
        if tier == "official" { planFirst = false }
    }

    /// The core did not take the start at all (no core, a file that is gone, a bad request), so no
    /// result will come: what to say. A refused start (a project gone, a model it does not know)
    /// comes as its result, with the reason.
    static func refused(_ r: [String: Any]?, daily: Bool) -> String? {
        if let file = r?["file"] as? String { return L("new.failFile %@", file) }
        let err = r?["error"] as? String
        // The computer did not answer at all: not through, click again.
        if r == nil { return L("send.unsent") }
        if err == "bad_request" || err == "store" || err == "no_folder" { return L("new.failOther %@", err ?? "") }
        return !daily && r?["msg_id"] as? String == nil ? L("new.failOther %@", err ?? "") : nil
    }

    func picked(_ s: UIState) -> ProjectInfo? { s.mini.projects.first { $0.id == project } }

    /// The model and effort shown in the corner and sent
    /// (always a real one, never “Default”): picked on this page; else what the core says (the last new
    /// task's, Claude Code's settings', the latest task's); else the list's first. The effort not picked:
    /// the core's when it is the core's model, else the model's own. The phone's `newTaskPick`.
    func shownModel(_ s: UIState) -> (model: String?, effort: String?) {
        let models = s.mini.computer.models ?? []
        func known(_ id: String?) -> String? { id.flatMap { i in models.contains { $0.id == i } ? i : nil } }
        let core = s.mini.computer.newTaskModel
        let m = known(model) ?? known(core?.model) ?? models.first?.id
        let own = models.first { $0.id == m }?.defaultEffort
        let coreEffort = core?.model == m ? core?.effort : nil
        let e = effort ?? coreEffort.flatMap { ModelMenu.efforts.contains($0) ? $0 : nil } ?? own
        return (m, e)
    }

    func worktreeAllowed(_ s: UIState) -> Bool { picked(s)?.git ?? false }

    // ------------------------------------------------------------ helper and Chrome

    /// The built-in helpers with a sentence of ours (Claude Code 2.1.339 lists these 7, measured 2026-12-08);
    /// any other is shown by its name only.
    static let knownAgents = ["claude", "claude-code-guide", "Explore", "general-purpose", "Plan", "statusline-setup", "web-fetch"]

    /// The helper shown and sent: the one picked while the computer still lists it, else none.
    func shownAgent(_ s: UIState) -> String? {
        guard let a = agent, s.mini.computer.agents?.contains(a) == true else { return nil }
        return a
    }

    /// “Use Chrome” as shown and sent: switched here, else off; nil when the core does not take it
    /// (an older core sends no `new_task_chrome`).
    func shownChrome(_ s: UIState) -> Bool? {
        guard s.mini.computer.newTaskChrome != nil else { return nil }
        return chrome ?? false
    }

    /// The two of them for `task.new` (and a suggestion's start): sent only when the core takes them.
    func agentChrome(_ s: UIState) -> [String: Any] {
        var a: [String: Any] = [:]
        if let n = shownAgent(s) { a["agent"] = n }
        if let c = shownChrome(s) { a["chrome"] = c }
        return a
    }

    func canSend(_ s: UIState) -> Bool {
        guard let p = picked(s), p.exists else { return false }
        return !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    /// From a suggestion it is the phone's `daily.action` start with this page's options, under
    /// `actionId` so the page finds its `daily.action.result`; otherwise `task.new`.
    func action(_ s: UIState, actionId: String? = nil) -> [String: Any] {
        if let d = daily {
            let m = shownMode(s)
            var t: [String: Any] = ["tier": m == "auto" ? "official" : "ask", "mode": m, "worktree": worktree && worktreeAllowed(s), "plan_first": false]
            let shown = shownModel(s)
            if let m = shown.model { t["model"] = m }
            if let e = shown.effort { t["effort"] = e }
            t.merge(agentChrome(s)) { $1 }
            var a: [String: Any] = [
                "type": "dailyAction", "action": "start", "action_id": actionId ?? "mac_" + UUID().uuidString,
                "batch_id": d.batch, "item_id": d.item, "stable_key": d.key,
                "start_text": text.trimmingCharacters(in: .whitespacesAndNewlines), "project_key": project ?? "", "task": t,
            ]
            if !files.isEmpty { a["files"] = files.map(\.path) }
            return a
        }
        var a: [String: Any] = [
            "type": "newTask", "project_id": project ?? "", "text": text.trimmingCharacters(in: .whitespacesAndNewlines),
            "tier": shownMode(s) == "auto" ? "official" : "ask", "mode": shownMode(s),
            "worktree": worktree && worktreeAllowed(s), "plan_first": false,
        ]
        let shown = shownModel(s)
        if let m = shown.model { a["model"] = m }
        if let e = shown.effort { a["effort"] = e }
        a.merge(agentChrome(s)) { $1 }
        if !files.isEmpty { a["files"] = files.map(\.path) }
        return a
    }
}

extension UIState {
    /// The projects a new task is offered (2026-12-03): the folders that are gone last, and without the
    /// throwaway folders Claude itself works in (its spares, scratch workspaces, temporary folders),
    /// which are no one's project; one picked by hand stays.
    func offered(_ picked: String? = nil) -> [ProjectInfo] {
        let l = mini.projects.filter { $0.id == picked || !Self.throwaway($0.path) }
        return l.filter(\.exists) + l.filter { !$0.exists }
    }

    static func throwaway(_ path: String) -> Bool {
        ["/.claude/", "/tmp/claude-", "/var/folders/", "/Library/Application Support/"].contains { path.contains($0) }
    }
}
