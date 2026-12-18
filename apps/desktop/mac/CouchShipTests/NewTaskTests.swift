// what the new task form allows and what it sends.
import XCTest
@testable import CouchShip

final class NewTaskTests: XCTestCase {
    private let s = UIState.decode(Data(#"""
    {"mini":{"projects":[
      {"id":"p_1","name":"couchship","path":"/tmp/code/couchship","git":true,"exists":true,"last_used":"2026-11-16T10:00:00.000Z"},
      {"id":"p_2","name":"notes","path":"/tmp/Documents/notes","git":false,"exists":true,"last_used":"2026-11-01T10:00:00.000Z"},
      {"id":"p_3","name":"old","path":"/x/old","git":true,"exists":false,"last_used":"2026-10-01T10:00:00.000Z"}],
     "computer":{"models":[{"id":"opus","model":"claude-opus-5-5","label":"Opus 5.5","price_ratio":1,"default_effort":"medium"},
                           {"id":"haiku","model":"claude-haiku-5-5","label":"Haiku 5.5","price_ratio":0.025,"tag":{"zh-CN":"\#u{6700}\#u{5FEB}","en":"Fastest"}}]},
     "tasks":[]}}
    """#.utf8))

    func testProjectsLatestFirstAndWhatTheyAllow() {
        XCTAssertEqual(s.mini.projects.map(\.name), ["couchship", "notes", "old"])
        var f = NewTaskForm()
        f.project = "p_2"
        XCTAssertFalse(f.worktreeAllowed(s), "not git: no own branch")
        f.project = "p_3"
        XCTAssertFalse(f.canSend(s), "folder gone")
        f.project = "p_1"
        XCTAssertFalse(f.canSend(s), "nothing written")
        f.text = "  改一下  "  // zh-ok: Chinese UI text
        XCTAssertTrue(f.canSend(s))
    }

    func testOfficialAutoTurnsPlanOff() {
        var f = NewTaskForm()
        f.planFirst = true
        f.setTier("official")
        XCTAssertFalse(f.planFirst)
        XCTAssertFalse(f.planAllowed)
    }

    func testWhatIsSent() {
        var f = NewTaskForm()
        f.project = "p_1"; f.text = "写 README"; f.mode = "acceptEdits"; f.model = "haiku"; f.effort = "low"  // zh-ok: Chinese UI text
        let a = f.action(s)
        XCTAssertEqual(a["type"] as? String, "newTask")
        XCTAssertEqual(a["project_id"] as? String, "p_1")
        XCTAssertEqual(a["text"] as? String, "写 README")  // zh-ok: Chinese UI text
        // Claude Code's own mode picked; the old tier goes along for an older core.
        XCTAssertEqual(a["mode"] as? String, "acceptEdits")
        XCTAssertEqual(a["tier"] as? String, "ask")
        XCTAssertEqual(a["plan_first"] as? Bool, false)
        XCTAssertEqual(a["worktree"] as? Bool, true)
        XCTAssertEqual(a["model"] as? String, "haiku")
        XCTAssertEqual(a["effort"] as? String, "low")
        var g = NewTaskForm(); g.project = "p_2"; g.text = "x"
        XCTAssertEqual(g.action(s)["worktree"] as? Bool, false, "not git")
        XCTAssertEqual(g.action(s)["mode"] as? String, "auto", "none picked and none known on the computer: Claude Code's Auto")
        XCTAssertEqual(g.action(s)["tier"] as? String, "official")
        XCTAssertEqual(g.action(s)["model"] as? String, "opus", "not picked: a real model all the same (2026-12-05), the list's first")
        XCTAssertEqual(g.action(s)["effort"] as? String, "medium", "with its own effort")
    }

    /// “Start” on a suggestion fills the page; only “Send” starts it,
    /// as the phone's `daily.action` start with the page's options and its own action id.
    func testFromTodayFillsThePageAndSendsTheSuggestionsStart() {
        let d = NewTaskDraft(text: "Tidy the tests", project: "p_2", daily: DailyRef(batch: "b1", item: "s_1", key: "k1"))
        var f = NewTaskForm(draft: d)
        XCTAssertEqual(f.text, "Tidy the tests")
        XCTAssertEqual(f.project, "p_2")
        f.text = "Tidy the tests, then run them"; f.model = "haiku"; f.effort = "low"
        let a = f.action(s, actionId: "mac_1")
        XCTAssertEqual(a["type"] as? String, "dailyAction")
        XCTAssertEqual(a["action"] as? String, "start")
        XCTAssertEqual(a["action_id"] as? String, "mac_1")
        XCTAssertEqual(a["batch_id"] as? String, "b1")
        XCTAssertEqual(a["item_id"] as? String, "s_1")
        XCTAssertEqual(a["stable_key"] as? String, "k1")
        XCTAssertEqual(a["start_text"] as? String, "Tidy the tests, then run them", "the words as edited")
        XCTAssertEqual(a["project_key"] as? String, "p_2")
        let t = a["task"] as? [String: Any]
        XCTAssertEqual(t?["tier"] as? String, "official", "官方自动 by default")  // zh-ok: Chinese UI text
        XCTAssertEqual(t?["mode"] as? String, "auto")
        XCTAssertEqual(t?["worktree"] as? Bool, false, "not git")
        XCTAssertEqual(t?["model"] as? String, "haiku")
        XCTAssertEqual(t?["effort"] as? String, "low")
        XCTAssertEqual(NewTaskForm(project: "p_1").action(s, actionId: "x")["type"] as? String, "newTask", "not from today: a plain new task")
    }

    func testModelsAndTaskModel() {
        XCTAssertEqual(s.mini.computer.models?.map(\.id), ["opus", "haiku"])
        XCTAssertEqual(s.mini.computer.models?[1].tagText("zh-Hans"), "最快")  // zh-ok: Chinese UI text
        let t = TaskItem.decodeOne(#"{"id":"t","name":"a","project":"p","stage":"doing","busy":false,"window":"open","tier":"ask","last_activity":"2026-11-16T10:00:00.000Z","model":"claude-haiku-5-5","model_label":"Haiku 5.5","effort":"low","model_by":"phone"}"#)!
        XCTAssertEqual(t.modelLabel, "Haiku 5.5")
        XCTAssertEqual(t.effort, "low")
    }

    /// The last options sent start the next new task, in both windows and after a restart;
    /// “Official auto” is never carried over, and a tier the
    /// person never picked is not either: a new task starts at “Routine auto”.
    func testLastOptionsAreRemembered() {
        let d = UserDefaults(suiteName: "couchship.test.newtask.\(UUID().uuidString)")!
        XCTAssertEqual(NewTaskForm.last(d), NewTaskForm(), "nothing sent yet: the defaults")
        XCTAssertEqual(NewTaskForm().tier, "official", "官方自动 by default")  // zh-ok: Chinese UI text
        // Sent with the old default “Ask me each time” never picked (what an older version kept): not carried.
        d.set(["tier": "ask", "away_hours": 2, "worktree": true, "plan_first": false], forKey: NewTaskForm.lastKey)
        XCTAssertEqual(NewTaskForm.last(d).tier, "official", "an old default is not a choice")
        var p = NewTaskForm()
        p.setTier("ask")
        p.remember(d)
        XCTAssertEqual(NewTaskForm.last(d).tier, "ask", "每次问我 picked by the person is carried")  // zh-ok: Chinese UI text
        var f = NewTaskForm()
        f.project = "p_2"; f.setTier("auto"); f.worktree = false; f.planFirst = true
        f.model = "sonnet"; f.effort = "low"; f.text = "not kept"
        f.remember(d)
        let g = NewTaskForm.last(d)
        // The model and effort are kept on the computer (shared with the phone), not here.
        XCTAssertEqual([g.tier, g.project ?? "", g.model ?? "", g.effort ?? ""], ["auto", "p_2", "", ""])
        XCTAssertFalse(g.worktree)
        XCTAssertTrue(g.planFirst)
        XCTAssertEqual(g.text, "", "the words are not carried over")
        var o = NewTaskForm()
        o.setTier("official")
        o.remember(d)
        XCTAssertEqual(NewTaskForm.last(d).tier, "official", "官方自动 sent last is carried")  // zh-ok: Chinese UI text
    }

    /// No “Cancel” any more; what is half written is there next time, until it is sent.
    func testWordsNotSentAreKept() {
        let d = UserDefaults(suiteName: "couchship.test.words.\(UUID().uuidString)")!
        var f = NewTaskForm()
        f.project = "p_2"; f.text = "half a sen"
        f.keepWords(d)
        XCTAssertEqual(NewTaskForm.open(d).text, "half a sen")
        XCTAssertEqual(NewTaskForm.open(d).project, "p_2")
        var sugg = NewTaskForm(draft: NewTaskDraft(text: "From today", project: "p_1", daily: DailyRef(batch: "b", item: "i", key: "k")))
        sugg.text += "!"
        sugg.keepWords(d)
        XCTAssertEqual(NewTaskForm.open(d).text, "half a sen", "a suggestion never takes the place of your own words")
        f.text = ""
        f.keepWords(d)
        XCTAssertEqual(NewTaskForm.open(d), NewTaskForm(), "sent: nothing kept")
    }

    /// 「+」 on a new task: files go along with the words, a folder does not.
    func testFilesGoAlong() throws {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent("cs-files-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: dir) }
        let a = dir.appendingPathComponent("a.png")
        try Data("x".utf8).write(to: a)
        var f = NewTaskForm()
        f.project = "p_1"; f.text = "look"
        XCTAssertNil(f.action(s)["files"])
        XCTAssertNil(f.add([a]))
        XCTAssertNil(f.add([a]))
        XCTAssertEqual(f.files, [a], "each once")
        XCTAssertNotNil(f.add([dir]), "a folder: says so")
        XCTAssertEqual(f.action(s)["files"] as? [String], [a.path])
        f.daily = DailyRef(batch: "b", item: "i", key: "k")
        XCTAssertEqual(f.action(s, actionId: "x")["files"] as? [String], [a.path])
        XCTAssertEqual(f.next().files, [], "the next one starts without")
    }

    /// The mini window's next new task (and opening its page again) starts with Chrome off and no
    /// helper, whatever the last one was sent with; the project and the rest are kept.
    func testHelperAndChromeStartOver() {
        var f = NewTaskForm()
        f.project = "p_1"; f.text = "look"; f.worktree = false
        f.agent = "Plan"; f.chrome = true
        let n = f.next()
        XCTAssertNil(n.agent)
        XCTAssertNil(n.chrome)
        XCTAssertEqual(n.project, "p_1")
        XCTAssertFalse(n.worktree)
        XCTAssertEqual(n.text, "")
        f.startOver()
        XCTAssertNil(f.agent)
        XCTAssertNil(f.chrome)
        XCTAssertEqual(f.text, "look", "the words stay")
    }

    func testRefusedOutright() {
        XCTAssertNotNil(NewTaskForm.refused(nil, daily: false), "no core")
        XCTAssertNotNil(NewTaskForm.refused(["ok": false, "error": "file: gone", "file": "a.png"], daily: false))
        XCTAssertNotNil(NewTaskForm.refused(["ok": false, "error": "store"], daily: true))
        XCTAssertNil(NewTaskForm.refused(["ok": true, "msg_id": "m1"], daily: false))
        XCTAssertNil(NewTaskForm.refused(["ok": false, "error": "expired", "msg_id": "m1"], daily: true), "its result says why")
    }

    /// The corner shows and the start
    /// sends a real model: picked here; else the core's (the last new task's, Claude Code's settings',
    /// the latest task's); else the list's first. No “quota left” line on the page any more.
    func testTheCornerIsARealModel() {
        let withCore = UIState.decode(Data(#"""
        {"mini":{"projects":[{"id":"p_1","name":"couchship","path":"/tmp/code/couchship","git":true,"exists":true,"last_used":"2026-11-16T10:00:00.000Z"}],
         "computer":{"models":[{"id":"opus","model":"claude-opus-5-5","label":"Opus 5.5","default_effort":"medium"},
                               {"id":"haiku","model":"claude-haiku-5-5","label":"Haiku 5.5","default_effort":"low"}],
                     "new_task_model":{"model":"haiku","effort":"high"}},
         "tasks":[]}}
        """#.utf8))
        var f = NewTaskForm(); f.project = "p_1"; f.text = "x"
        XCTAssertEqual(f.shownModel(withCore).model, "haiku", "the core's")
        XCTAssertEqual(f.shownModel(withCore).effort, "high", "with the core's effort")
        XCTAssertEqual(f.action(withCore)["model"] as? String, "haiku")
        XCTAssertEqual(f.action(withCore)["effort"] as? String, "high")
        f.model = "opus"
        XCTAssertEqual(f.shownModel(withCore).model, "opus", "picked here")
        XCTAssertEqual(f.shownModel(withCore).effort, "medium", "the picked model's own effort, not the core's")
        f.effort = "max"
        XCTAssertEqual(f.shownModel(withCore).effort, "max")
        XCTAssertEqual(NewTaskForm().shownModel(s).model, "opus", "no word from the core: the list's first")
        XCTAssertEqual(NewTaskForm().shownModel(UIState()).model, nil, "no list: nothing")
    }

    /// Claude's own throwaway folders are not offered (2026-12-03: spare-…, scratch-…, probe-run), one
    /// picked by hand stays; the folders that are gone come last.
    func testThrowawayFoldersAreNotOffered() {
        let u = UIState.decode(Data(#"""
        {"mini":{"projects":[
          {"id":"a","name":"spare-6N","path":"/tmp/me/.claude/spares/spare-6N","git":false,"exists":true},
          {"id":"b","name":"probe","path":"/private/tmp/claude-501/x/probe","git":false,"exists":true},
          {"id":"c","name":"scratch","path":"/tmp/me/Library/Application Support/Claude/scratch-workspaces/1/scratch","git":false,"exists":true},
          {"id":"d","name":"gone","path":"/tmp/me/gone","git":true,"exists":false},
          {"id":"e","name":"app","path":"/tmp/me/Projects/app","git":true,"exists":true}],"tasks":[]}}
        """#.utf8))
        XCTAssertEqual(u.offered().map(\.id), ["e", "d"])
        XCTAssertEqual(u.offered("b").map(\.id), ["b", "e", "d"])
    }
}
