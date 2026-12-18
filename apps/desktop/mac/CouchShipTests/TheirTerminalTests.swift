// A task is shown in one place only: one opened in the user's own terminal is not listed again here.

import XCTest
@testable import CouchShip

@MainActor
final class TheirTerminalTests: XCTestCase {
    /// As `ps -axo pid=,ppid=,tty=,args=` wrote it on 2026-12-03.
    private let ps = Processes("""
      10     1 ??       /System/Applications/Utilities/Terminal.app/Contents/MacOS/Terminal
      11    10 ttys003  login -pf me
      12    11 ttys003  -zsh
      13    12 ttys003  claude attach 080a9053
      20     1 ??       /Applications/iTerm.app/Contents/MacOS/iTerm2
      21     1 ??       /u/me/Library/Application Support/iTerm2/iTermServer-3.6.1 /u/me/x.socket
      22    21 ttys004  -zsh
      23    22 ttys004  /u/me/.local/bin/claude agents
      24    22 ttys008  claude
      30     1 ??       /u/me/Applications/CouchShip.app/Contents/MacOS/CouchShip
      31    30 ttys005  /u/me/.local/bin/claude attach 269e13fa
      40     1 ??       /Applications/Claude.app/Contents/MacOS/Claude
      41    40 ??       /u/me/Library/Application Support/Claude/claude-code/2.1.331/x/claude.app/Contents/MacOS/claude --resume a
      50     1 ??       tmux new -s work
      51    50 ttys006  claude attach aaaabbbb
      52    12 ttys007  tmux attach -t work
      60     1 ??       claude agents --json
    """, own: 999)
    private let term = "/System/Applications/Utilities/Terminal.app", iterm = "/Applications/iTerm.app"

    func testWhereATaskIsOpen() {
        XCTAssertEqual(ps.attached("080a9053-1111"), Seat(tty: "/dev/ttys003", app: term))
        XCTAssertNil(ps.attached("269e13fa-1111"), "only here in CouchShip")
        XCTAssertNil(ps.attached("11111111-1111"))
        XCTAssertEqual(ps.attached("aaaabbbb-1")?.app, term, "in tmux: the terminal tmux shows in")
        XCTAssertEqual(ps.seat(24), Seat(tty: "/dev/ttys008", app: iterm), "below iTerm2's server")
        XCTAssertNil(ps.seat(41), "the desktop app")
        XCTAssertEqual(ps.table, Seat(tty: "/dev/ttys004", app: iterm))
        XCTAssertNil(Processes("31 30 ttys005 claude attach 269e13fa\n30 1 ?? /x/Debug/Other", own: 30).attached("269e13fa"), "our own child")
    }

    private func one(_ id: String, _ place: Session.Place = .terminal, pid: Int32? = nil, ours: Bool = false, seat: Seat? = nil) -> Session {
        Session(id: id, cwd: "/", pid: pid, busy: true, place: place, ours: ours, seat: seat)
    }

    func testWhatAClickDoes() {
        func way(_ s: Session, theirs: Bool = true, fresh: Bool = false) -> TheirTerminal.Way { TheirTerminal.way(s, ps, theirs: theirs, fresh: fresh) }
        let at = TheirTerminal.Way.front(Seat(tty: "/dev/ttys003", app: term))
        XCTAssertEqual(way(one("080a9053-1")), at)
        XCTAssertEqual(way(one("080a9053-1"), theirs: false), at, "for everyone: never a second one")
        XCTAssertEqual(way(one("bbbb0000-1"), fresh: true), .open, "CouchShip started it, never opened")
        XCTAssertEqual(way(one("bbbb0000-1")), .front(Seat(tty: "/dev/ttys004", app: iterm)), "maybe entered from the table: there, not a copy")
        XCTAssertEqual(way(one("bbbb0000-1"), theirs: false), .no)
        XCTAssertEqual(way(one("c", .elsewhere, pid: 24)), .front(Seat(tty: "/dev/ttys008", app: iterm)))
        XCTAssertEqual(way(one("c", .elsewhere, pid: 41)), .no)
        XCTAssertEqual(way(one("c", .resting)), .no)
    }

    func testNotShownHereASecondTime() {
        let x = Terminals.shared, seat = Seat(tty: "/dev/ttys003", app: term)
        defer { x.pose([:], tabs: []) }
        x.pose(["t1": one("a"), "t2": one("b", seat: seat), "t3": one("c", .elsewhere, seat: seat), "t4": one("d", .elsewhere)], tabs: ["t1", "t2"])
        XCTAssertEqual(x.tabs(0), ["t1"])
        XCTAssertEqual(x.count, 1)
        XCTAssertEqual(["t1", "t2", "t3", "t4"].filter(x.away), ["t2", "t3"])
        x.pose(["t1": one("a", ours: true), "t4": one("d", .elsewhere)], tabs: ["t1"], theirs: true)
        XCTAssertEqual(x.count, 0, "who works in terminals has none here")
        XCTAssertEqual(x.unopened, [])
        XCTAssertTrue(x.away("t1"))
        XCTAssertFalse(x.away("t4"), "in the desktop app: here on the left as before")
    }

    func testWhatIsRun() {
        XCTAssertEqual(TheirTerminal.command(Session(id: "080a9053-1111", cwd: "/a/it's", pid: nil, busy: false, place: .terminal), claude: "/b/claude"),
                       "#!/bin/zsh -l\nrm -f \"$0\"\ncd '/a/it'\\''s' 2>/dev/null || true\nexec '/b/claude' attach 080a9053\n")
        XCTAssertNotNil(TheirTerminal.script(TheirTerminal.terminal, tty: "/dev/ttys003"))
        XCTAssertNil(TheirTerminal.script("com.mitchellh.ghostty", tty: "/dev/ttys003"))
        XCTAssertNil(TheirTerminal.script(TheirTerminal.terminal, tty: "x\" then quit"))
    }
}
