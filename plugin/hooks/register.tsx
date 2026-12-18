// Runs inside each Claude Code window. Reports what happens to the CouchShip core and carries
// answers back. It holds no keys and never answers on its own: when the
// core is not running, or does not answer, Claude Code asks on the computer as usual.
// The rules live in ../src/link.ts (tested on their own, C6); this file only wires them to Claude Code.
import type { Register } from 'claude-code'
import { ASK_TOOL, ASK_TOOL_SPEC, askEvent, askToolEvent, withAsk } from '../src/ask.ts'
import { Asked } from '../src/asked.ts'
import { AtLines, claim } from '../src/at.ts'
import { AT_COMPUTER_TOOL, AT_COMPUTER_TOOL_SPEC, atComputerEvent, phoneNote } from '../src/at_computer.ts'
import {
  type BackgroundEvent,
  backgroundEvent,
  helperBrief,
  helperReport,
  NOTHING_BEHIND,
  withoutTask,
} from '../src/behind.ts'
import { Blocked } from '../src/blocked.ts'
import { asks } from '../src/check.ts'
import { allDoneAtTurnEnd, checklistEvent, NEXT_STEP_BOX, PLAN_TOOL } from '../src/checklist.ts'
import { CwdWatch } from '../src/cwd.ts'
import { drawingOf } from '../src/drawing.ts'
import { type Cmd, type CmdOutcome, Link, ModelWatch, sameModel, socketUsable, withModel } from '../src/link.ts'
import { Live } from '../src/live.ts'
import { looked, notLooked } from '../src/looked.ts'
import { toolOutputEvent } from '../src/output.ts'
import { isOwnTurn } from '../src/own_turn.ts'
import {
  CONTINUE_LINE,
  checkInput,
  handCard,
  PEOPLE_TOOL_SPECS,
  peopleTool,
  readPeopleCard,
  type ToolAnswer,
  toolResult,
} from '../src/people.ts'
import { pictureId, readPictures } from '../src/pictures.ts'
import { withPlain } from '../src/plain.ts'
import { dismissedEvent, proposalEvent, waitingOfferEvent } from '../src/proposal.ts'
import { ready } from '../src/ready.ts'
import { runCommand } from '../src/run.ts'
import { Heard } from '../src/runnable.ts'
import { notesOf, noteThinking, Said } from '../src/said.ts'
import { autoReloadAllowed, parseSlash, slashRefused } from '../src/slash.ts'
import { backgroundIdOf, backgroundOutputOf, Stopper } from '../src/stopper.ts'
import { firstAppleLanguage, type Lang, langOf, SWITCH_DESKTOP, switchedLine } from '../src/switched.ts'
import { measureEvent, usageEvent } from '../src/usage.ts'
import { Waiting } from '../src/waiting.ts'
import { Waker } from '../src/wake.ts'

// Stamped with the app's version when the app is built (bundle-core.sh, C21); this is a dev run's.
const VERSION = '0.1.0'

/** A line sent to a person is back in the composer about this long after the hook; looked for this often. */
const BOX_BACK_MS = 80
const BOX_LOOKS = 12
/** The window waits on a permission between turns: looked at this much later (`lookAfterTurn`). */
const AFTER_TURN_MS = 1_000

export const register: Register = (on) => {
  let link: Link | undefined
  /**
   * Says hello for a conversation and starts everything kept for it afresh: at the window's start,
   * and when the window goes on with another one. Set at session start.
   */
  let greet: ((window: string, cwd: string) => Promise<void>) | undefined
  /** `greet` for the conversation the window is in now, when no `classic.SessionStart` told it. */
  let goOn: (() => Promise<void>) | undefined
  /**
   * The conversation ended. `/clear`, and `/resume` or `/branch` in the window, go on in the same
   * process under another session id with no `session.start` (measured 2026-12-11, Claude Code
   * 2.1.346): what comes next is greeted as that one.
   */
  let ended = false
  /** The main loop's running turn, for `stop`. */
  let turnId: string | undefined
  /** How many main-loop turns ended since this plugin started (src/ready.ts). */
  let turnsEnded = 0
  /** The main-loop turn that called the desktop app's next-step box. */
  let wrappedTurn: string | true | undefined
  /** The window's list is the desktop app's plan: its step in progress is done when a turn ends. */
  let planList = false
  /** Cards waiting for the core: stopped when the computer answers first. */
  const waiting = new Waiting()
  /** Calls with a dialog up, for an answer from here to one that went back to the window. */
  const dialogs = new Asked()
  /** A step auto mode refused, asked about by the window after the turn (src/blocked.ts). */
  let blocked: Blocked | undefined
  /** What the window is doing, as `session.state` last said; undefined where that is never heard. */
  let doing: { status: string; waitingFor?: string } | undefined
  /** A wait that does not hold the hook it is called in. Set at session start. */
  let wait: (ms: number) => Promise<void> = () => Promise.resolve()
  /** A card for the step the window's dialog asks about, or that dialog taken away (src/blocked.ts). */
  const askAfterTurn = (left: ReturnType<Blocked['dialogUp']>, card: string) => {
    const to = link
    const of = blocked
    if (left === 'close') void wait(0).then(() => of?.close())
    else if (left && to)
      void to
        .flushNow()
        .then(() => to.left(card, left, () => of?.open(card) === true))
        .catch(() => {})
  }
  /**
   * The window waits on a permission with no turn under way and no call's own dialog up: the dialog
   * for a step auto mode refused. Looked at a moment later, when a helper's permission that came
   * with the same state has its card.
   */
  const lookAfterTurn = () =>
    void wait(AFTER_TURN_MS).then(() => {
      if (doing?.status !== 'waiting' || doing.waitingFor !== 'permission prompt') return
      if (turnId !== undefined || ownSwitch || waiting.size() > 0 || dialogs.anyUp()) return
      const card = cardId()
      askAfterTurn(blocked?.dialogUp(card), card)
    })
  let nextCard = 0
  /** A new card's id, unlike any other window's. Set at session start. */
  let cardId: () => string = () => ''
  /** The phone's stop: the turn, then background commands and subagents (C12). Set at session start. */
  let stopper: Stopper | undefined
  /** What the last turn left running (src/behind.ts), so one stopped from the phone comes off at once. */
  let behindNow: BackgroundEvent | undefined
  /** The window's folder as last told to the core (C22: the desktop app moves a session after it starts). */
  let cwd: CwdWatch | undefined
  /** The model and effort: picked on a phone or the Mac, or the window's own. */
  let models = new ModelWatch()
  /** What Claude says a step at a time. */
  let said = new Said()
  /** What the main loop is doing inside one request, as it streams. */
  let live = new Live()
  /** The commands Claude showed with a "Run" since this load: any other is asked about. */
  let heard = new Heard()
  /** The desktop app's own tools, to wake a session it put away. */
  let waker: Waker | undefined
  /** The window's permission mode as the classic hooks last said it. */
  let mode: string | undefined
  /** Whether the turn under way was started by the person (see `sawMode`); true until one says otherwise. */
  let ownTurn = true
  /** The last permission check made for the desktop app's tools, said when a call was not made (why, for the core's log). */
  let lastCheck = ''
  /** Where the window runs (`terminal`, …), from `session.start`. */
  let surface: string | undefined
  /**
   * After a pick or a request: a desktop app window is switched itself to the pick, and a pick the
   * window does not show is said under the prompt. Set at session start.
   */
  let showPick: (() => void) | undefined
  let switchPick: (() => void) | undefined
  // The window running this plugin's own `/model`, `/effort` (switchPick): a turn that starts or ends
  // meanwhile, other than the person's turn already under way, is that command's, not a turn of
  // work, and is not told to the core (it would say "done" and close the window's cards).
  let ownSwitch = false
  const ownTurns = new Set<string>()
  // Not named `isOwnTurn`: that is the imported check of who started a turn (src/own_turn.ts), used at
  // `prompt.submit`. A local of that name hid it from 2026-12-08 to 12-09, every turn read as not the
  // person's, and the window's permission mode was never told to the core (W17d).
  const isSwitchTurn = (id: string) => ownTurns.has(id) || (ownSwitch && turnId !== id)
  /** The note before the phone's words last put in (src/at_computer.ts): words wait for it in order. */
  let notes: Promise<void> = Promise.resolve()
  /** The language of the person's Mac (src/switched.ts). Set at session start. */
  let langHere: (() => Promise<Lang>) | undefined
  /** "@name ..." typed here: to that person, never to Claude (src/at.ts). */
  const atLines = new AtLines({
    send: (line, contact_ref, call_id) =>
      link ? link.peopleAt(line, contact_ref, call_id) : Promise.resolve({ kind: 'away' as const }),
    lang: () => langHere?.() ?? Promise.reject(new Error('no session yet')),
    now: () => Date.now(),
    rand: Math.random,
    kept: (line) => emptyBox?.(line),
  })
  /**
   * Claude Code puts a dropped prompt back in the composer (measured 2.1.346, 2026-12-12): Enter once
   * more would send it to the person again, and the next words for Claude would start with "@name"
   * and go to them too. Taken out once it is back, only while the box reads exactly that line.
   */
  let emptyBox: ((line: string) => void) | undefined

  on('session.start', async ($, e, next) => {
    // CouchShip's own tool for windows with no next-step box ("the window asks you"): listed from turn one.
    await $.tool.register(ASK_TOOL_SPEC).catch(() => {})
    // And for a step only the person can do at the computer ("to do at your computer").
    await $.tool.register(AT_COMPUTER_TOOL_SPEC).catch(() => {})
    // Contacts (src/people.ts): who is in this window's people list, a matter's draft, reading a matter,
    // progress, a question, a delivery. Each answered by the core; nothing done here when it is away.
    for (const spec of PEOPLE_TOOL_SPECS) await $.tool.register(spec).catch(() => {})
    const r = await next(e)
    surface = e.surface ?? undefined
    const home = (await $.env.get('HOME')) ?? ''
    const dataDir = (await $.env.get('COUCHSHIP_DATA_DIR')) ?? `${home}/Library/Application Support/CouchShip`
    const socketPath = `${dataDir}/run/plugin.sock`
    // Over 100 bytes neither side uses the socket: the core is away, the
    // window asks as usual.
    if (!socketUsable(socketPath)) return r
    // A timer that does not hold the calling hook: `$.clock.after` calls back later.
    const sleep = (ms: number) => new Promise<void>((ok) => void $.clock.after(ms, ok))
    wait = sleep
    // Claude Code's version for the core (the "not yet adapted" check); none when the host has none.
    const claudeVersion = await $.session
      .version()
      .then((v) => v.base ?? v.version)
      .catch(() => undefined)
    const linkFor = (window: string, at: string) =>
      new Link({
        window,
        now: () => Date.now(),
        sleep,
        // Inside a hook a timer's wait counts against its 10 seconds and a running `$` call does not
        // (measured 2026-12-04, link.ts HOLD_RETRY_MS). Only while the core is away, every 1 or 5 s.
        wait: (ms) =>
          $.process.run(['/bin/sleep', String(ms / 1000)]).then(
            () => {},
            () => sleep(ms),
          ),
        randomId: cardId,
        hello: {
          plugin_version: VERSION,
          claude_version: claudeVersion,
          cwd: at,
          surface: e.surface ?? undefined,
          // A person at the prompt, or a `-p` run / SDK (a background task). The model and the
          // permission mode are reported where they apply: `usage` events and each card.
          started_by: e.isInteractive ? 'user' : 'bg',
          // This plugin has the contacts tools and takes a `say` with `people_card`.
          people: true,
        },
        request: async (c) => {
          const res = await $.http.fetch(`http://couchship${c.path}`, {
            method: c.method,
            socketPath,
            headers: { 'content-type': 'application/json' },
            body: c.body === undefined ? undefined : JSON.stringify(c.body),
          })
          let json: unknown = null
          try {
            json = res.text ? JSON.parse(res.text) : null
          } catch {
            json = null
          }
          return { status: res.status, json }
        },
      })
    const stops = new Stopper({
      abortTurn: (id) => $.turn.abort({ turnId: id }),
      sleep,
      listAgents: async () => (await $.agent.list()).map((a) => ({ id: a.id, status: a.status })),
      taskStop: async (id) => {
        const r = await $.tool.call({ tool: 'TaskStop', task_id: id })
        if (r.deny !== undefined) return { ok: false, error: r.deny }
        return r.isError ? { ok: false, error: String(r.text ?? r.result ?? '') } : { ok: true }
      },
    })
    stopper = stops
    const wakerFor = () =>
      new Waker({
        check: async (tool, input) => {
          const r = await $.tool.check({ tool, input })
          // An ask a rule, a plugin's hook or a setting made is a person's to answer, whatever the mode.
          // (`hook` names the classic hook the verdict was reached under, also when it asked nothing.)
          lastCheck = `${r.decision} rule=${r.rule ?? ''} hook=${r.hook ?? ''} setting=${r.setting ?? ''} plugin=${r.plugin ?? ''} mode=${mode ?? ''}`
          // The desktop app's tools come with a whole-tool rule of the app's own (`rule` is the tool's
          // name; measured 2026-12-07 in an Auto window, where the model's own call of the same tool ran
          // with no dialog): that one is the mode's to settle, not a person's.
          const ownRule = r.rule === tool
          return r.decision === 'ask' && ((r.rule && !ownRule) || r.setting || r.plugin) ? 'ask-person' : r.decision
        },
        mode: () => mode,
        call: async (tool, input) => {
          const r = await $.tool.call({ tool, ...input })
          if (r.deny !== undefined) return { text: r.deny, failed: true }
          return { text: String(r.text ?? ''), failed: r.isError === true }
        },
      })
    let wakes = wakerFor()
    // Only a desktop app window is switched itself: `/model` there is for this session only, in a
    // terminal it waits for a key press and becomes the global default.
    // A window whose kind is not known is left alone, as a terminal. SWITCH_DESKTOP false (or COUCHSHIP_DESKTOP_SWITCH=0): a
    // desktop app window is left alone too, and noted as one (the phone and the Mac say so).
    const switches =
      e.surface === 'desktop' &&
      SWITCH_DESKTOP &&
      (await $.env.get('COUCHSHIP_DESKTOP_SWITCH').catch(() => undefined)) !== '0'
    // The language of the person's Mac (CouchShip's screens follow it), else the shell's.
    const windowLang = async (): Promise<Lang> => {
      const r = await $.process.run(['/usr/bin/defaults', 'read', '-g', 'AppleLanguages']).catch(() => undefined)
      const apple = r?.exitCode === 0 ? firstAppleLanguage(r.stdout) : undefined
      if (apple) return langOf(apple)
      const shell = [
        await $.env.get('LC_ALL').catch(() => undefined),
        await $.env.get('LC_MESSAGES').catch(() => undefined),
        await $.env.get('LANG').catch(() => undefined),
      ].find((v) => v && v !== 'C' && v !== 'POSIX' && !v.startsWith('C.'))
      return langOf(shell ?? undefined)
    }
    let lang: Promise<Lang> | undefined
    langHere = () => {
      if (!lang) lang = windowLang()
      return lang
    }
    let shownLine: string | undefined
    const sayUnshown = async () => {
      const p = models.unshown(link?.coreHere() ?? false, switches)
      if (p && !lang) lang = windowLang()
      const text = p && lang ? switchedLine(await lang, p, models.own()) : undefined
      if (text === shownLine) return
      shownLine = text
      $.ui.status(text)
    }
    // What the window shows, said under its prompt, and told to the core when that changes: the
    // phone's and the Mac's task page then note that the window shows another model than the one in
    // use. Safe inside any hook: nothing here runs a command.
    let toldShown: boolean | undefined
    showPick = () => {
      void sayUnshown().catch(() => {})
      const shown = models.unshown(true, switches) === undefined
      // Nothing to tell for a window nobody picked for (each load would otherwise say so once).
      if (shown === toldShown || (shown && toldShown === undefined && !models.picking())) return
      toldShown = shown
      link?.report({ kind: 'model_shown', shown })
    }
    // Switches the window itself to the pick (a desktop app window). `$.command.run` is refused in
    // a hook the turn or the session's start waits on, so this is only called from the core's
    // command and, through a timer, after a turn ends; the command waits for the window to be idle.
    // One refused or not taken is tried again after the next turn, up to SWITCH_TRIES times.
    switchPick = () => {
      const s = switches ? models.toSwitch() : undefined
      if (!s) return
      void (async () => {
        let ok = true
        ownSwitch = true
        try {
          if (s.model) {
            await $.command.run({ command: 'model', args: s.model })
            ok = sameModel(await $.session.model(), s.model)
          }
          if (ok && s.effort) await $.command.run({ command: 'effort', args: s.effort })
        } catch {
          ok = false
        }
        ownSwitch = false
        models.switchDone(ok)
        showPick?.()
      })().catch(() => {})
    }
    const runCmd = async (cmd: Cmd): Promise<CmdOutcome> => {
      if (cmd.kind === 'model') {
        // From the next request on (4.10), whatever the window: no settings file touched. A desktop
        // app window is switched itself too (this session only); elsewhere a line says so.
        models.picked({ model: cmd.model, effort: cmd.effort })
        // Told again for each pick: the core forgets the note when a pick comes (a terminal window,
        // or one switched SWITCH_TRIES times in vain, still does not show it).
        toldShown = undefined
        showPick?.()
        // Switched now when the window is idle; while a turn is under way, once it ends (turn.complete).
        if (turnId === undefined) void $.clock.after(0, () => switchPick?.())
        return { outcome: 'delivered' }
      }
      if (cmd.kind === 'wake') return wakes.wake(cmd.session, cmd.text ?? undefined, cmd.mode ?? undefined)
      if (cmd.kind === 'archive') return wakes.archive(cmd.session)
      if (cmd.kind === 'set_mode') return wakes.setMode(cmd.session, cmd.mode)
      if (cmd.kind === 'start') {
        const r = await wakes.start({
          cwd: cmd.cwd,
          text: cmd.text,
          mode: cmd.mode,
          worktree: cmd.worktree,
          title: cmd.title ?? undefined,
        })
        return r.outcome === 'started' ? r : { ...r, message: `${r.message ?? ''} [${lastCheck}]` }
      }
      if (cmd.kind === 'titles') {
        const titles = await wakes.titles(cmd.sessions ?? [])
        if (!titles) return { outcome: 'failed', message: 'not allowed in this session' }
        link.report({ kind: 'desktop_titles', titles })
        return { outcome: 'delivered' }
      }
      if (cmd.kind === 'answer')
        return (await blocked?.answer(cmd.card_id, cmd.decision)) ?? dialogs.answer(cmd.card_id, cmd.decision)
      // A new task woken here by a note: ready for the person's first words once that note's turn
      // is over and the app runs this session in the mode they picked (src/ready.ts).
      if (cmd.kind === 'ready')
        return ready(
          {
            now: () => Date.now(),
            sleep,
            turnRunning: () => turnId !== undefined,
            turnsEnded: () => turnsEnded,
            appMode: () => wakes.appMode(),
          },
          cmd.mode ?? undefined,
        )
      if (cmd.kind === 'say') {
        // `/compact`, `/model …`: run as the slash command (C14), not sent as words. Not with a
        // matter's card: those words go in as words, after the card.
        const slash = cmd.people_card === undefined && typeof cmd.text === 'string' ? parseSlash(cmd.text) : undefined
        if (slash) {
          const no = slashRefused(slash, e.surface ?? undefined)
          if (no) return { outcome: 'failed', message: no }
          await $.command.run({ command: slash.command, args: slash.args })
          return { outcome: 'delivered' }
        }
        // Into the running turn once the tool call under way is done (`wait: false`), as words typed
        // at the computer mid-turn are: not held till the whole turn ends.
        // The phone's words (not the Mac's): a note to Claude goes in just before them, that the
        // person is away from the computer (src/at_computer.ts).
        // Words go in in the order they came (each `say` runs on its own): the next waits for this
        // one's note, then each is handed in as soon as its turn in line comes.
        const note = phoneNote(cmd.from_phone)
        // A matter's card the person asked for (they said a line, or tapped "Let Claude continue"):
        // put in as material just before their words, in the same turn, never on its own (CC-183).
        const card = readPeopleCard(cmd.people_card)
        if (card && !lang) lang = windowLang()
        // Only with a card does a blank line become "Let Claude continue" (the button's words); a plain
        // `say` goes in as it came.
        if (!card && typeof cmd.text !== 'string') return { outcome: 'failed', message: 'nothing to say' }
        const words = !card
          ? (cmd.text as string)
          : typeof cmd.text === 'string' && cmd.text.trim() !== ''
            ? cmd.text
            : CONTINUE_LINE[(await lang) ?? 'en']
        // With a card, its words are handed in inside the line too: a card that comes next is not put
        // in between this card and the words it goes with. The card names the line it goes with.
        if (card) {
          const handed = notes.then(async () => {
            if (note) await $.session.append(note)
            return handCard(
              {
                append: (n) => $.session.append(n),
                submit: (text) => $.prompt.submit({ text, asUser: true, wait: false }),
              },
              card,
              words,
            )
          })
          notes = handed.then(
            () => {},
            () => {},
          )
          return await handed
        }
        const inLine = notes.then(async () => {
          if (note) await $.session.append(note)
        })
        notes = inLine.catch(() => {})
        await notes
        const r = await $.prompt.submit({ text: words, asUser: true, wait: false })
        // Not entered: after a stop on the computer the engine refuses a plugin's prompt until the
        // person types again (measured, "Mod complete stop"), or a hook refused it.
        if (r.drop !== undefined) return { outcome: 'window_stopped', message: r.drop }
        return { outcome: 'delivered' }
      }
      if (cmd.kind === 'run') {
        // A one-line command from Claude's reply, tapped "Run" on the phone or the Mac:
        // Claude Code's check first, an ask a card for the person, then
        // the window's own Bash tool, word for word, and the command and its output said as the person.
        return runCommand(cmd.command, {
          check: async (command) => {
            const r = await $.tool.check({ tool: 'Bash', input: { command } })
            return { decision: r.decision, reason: r.reason, rule: r.rule }
          },
          ask: async (command, mustAsk) => {
            if (!link) return 'none'
            const d = await link.permission({
              tool: 'Bash',
              input: { command },
              permission_mode: mode,
              agent: null,
              ...(mustAsk ? { must_ask: true } : {}),
            })
            return d === null ? 'none' : d.behavior
          },
          bash: async (command) => {
            const r = await $.tool.call({ tool: 'Bash', command })
            if (r.deny !== undefined) return { text: '', failed: true, deny: r.deny }
            return { text: String(r.text ?? ''), failed: r.isError === true }
          },
          submit: async (text) => {
            const r = await $.prompt.submit({ text, asUser: true, wait: false })
            return r.drop !== undefined ? { drop: r.drop } : {}
          },
          heard: (command) => heard.has(command),
        })
      }
      if (cmd.kind === 'stop_task') {
        // One piece of the work left running, stopped from the phone or the Mac;
        // the list goes out without it at once, the next turn's end reports it afresh anyway.
        const one = await stops.stopOne(cmd.task_id)
        if (one.outcome === 'stopped' && behindNow) {
          behindNow = withoutTask(behindNow, cmd.task_id)
          link?.report(behindNow)
        }
        return one
      }
      const stopped = await stops.stop(turnId)
      // Everything left running was ended too: the task is no longer at work behind the scenes.
      if (stopped.outcome !== 'failed') {
        behindNow = NOTHING_BEHIND
        link?.report(NOTHING_BEHIND)
      }
      return stopped
    }
    greet = async (window, at) => {
      ended = false
      link?.stop()
      turnId = undefined
      wrappedTurn = undefined
      planList = false
      behindNow = undefined
      cwd = new CwdWatch(at)
      models = new ModelWatch()
      said = new Said()
      live = new Live()
      heard = new Heard()
      toldShown = undefined
      wakes = waker = wakerFor()
      cardId = () => `${window.slice(0, 8)}-${Date.now().toString(36)}-${(nextCard++).toString(36)}`
      // What auto mode refused was the last conversation's: not asked about in this one.
      blocked = new Blocked({
        sleep,
        submit: async (text) => {
          const r = await $.prompt.submit({ text, asUser: true, wait: false })
          return r.drop !== undefined ? { drop: r.drop } : {}
        },
      })
      link = linkFor(window, at)
      // A pick shown under the prompt was the last conversation's.
      showPick?.()
      await link.start()
      link.serveCommands(runCmd)
    }
    const greeted = greet
    goOn = async () => {
      try {
        await greeted(await $.session.id(), await $.session.root())
      } catch {
        // Never in the way of the person's words: told at the next turn.
      }
    }
    await greet(await $.session.id(), e.cwd)
    return r
  })

  // Commands waiting for the person's OK described in plain words.
  on('prompt.compose', async (_$, e, next) => {
    const r = await next(e)
    return { ...r, sections: withAsk(withPlain(r.sections)) }
  })

  on('session.end', async (_$, e, next) => {
    const over = link
    over?.report({ kind: 'session_end', reason: e.reason })
    // Before the wait: this event's time is short, and a core slow to answer may outlast it.
    ended = true
    await over?.flushNow()
    over?.stop()
    return next(e)
  })

  // The window goes on with another conversation: `e.session_id` is the one it has from now on
  // (`$.session.id()` still says the last one here after a `/resume`).
  on('classic.SessionStart', async (_$, e, next) => {
    if (ended) await greet?.(e.session_id, e.cwd)
    return next(e)
  })

  on('turn.start', async ($, e, next) => {
    if (e.agentId === undefined && ownSwitch && turnId === undefined) {
      ownTurns.add(e.turnId)
      return next(e)
    }
    if (e.agentId === undefined) {
      if (ended) await goOn?.()
      // Only there to take a dialog away (src/blocked.ts): stopped as it starts, not told to the core.
      if (blocked?.turnStarted(e.text)) {
        ownTurns.add(e.turnId)
        void $.clock.after(0, () => void $.turn.abort({ turnId: e.turnId }).catch(() => {}))
        return next(e)
      }
      turnId = e.turnId
      // The folder may have moved since the session started (C22): look before the turn.
      const moved = cwd?.seen(await $.session.root().catch(() => undefined))
      if (moved) link?.report(moved)
      link?.report({ kind: 'turn_start', turn_id: e.turnId })
      // Not in a terminal: what the desktop app calls this session, so it can be woken there later.
      if (surface !== 'terminal')
        void waker?.ownId().then((own) => {
          if (own) link?.report({ kind: 'desktop_id', ...own })
        })
    }
    return next(e)
  })

  // The window's own model switched (Claude Code 2.1.335 classic PostModelSwitch): told now, not
  // with the next request.
  on('classic.PostModelSwitch', (_$, e, next) => {
    if (e.agent_id === undefined) {
      const m = models.modelSwitched(e.to_model, e.source)
      if (m) link?.report(m)
      showPick?.()
    }
    return next(e)
  })

  // `/cd`, the host moving the session, a worktree move (Claude Code 2.1.322: classic CwdChanged).
  on('classic.CwdChanged', (_$, e, next) => {
    const moved = cwd?.seen(e.new_cwd)
    if (moved) link?.report(moved)
    return next(e)
  })

  on('turn.complete', (_$, e, next) => {
    if (e.agentId === undefined && isSwitchTurn(e.turnId)) {
      ownTurns.delete(e.turnId)
      return next(e)
    }
    if (e.agentId === undefined) {
      // The last step's words were reported with the step; here only when no step did.
      const end = said.complete(e.turnId, e.answer)
      if (end) link?.report(end)
      if (e.answer) heard.note(e.answer)
      const done = e as unknown as { reason?: unknown; durationMs?: unknown }
      link?.report({
        kind: 'turn_complete',
        turn_id: e.turnId,
        aborted: e.isAborted,
        reason: typeof done.reason === 'string' ? done.reason : undefined,
        ms: typeof done.durationMs === 'number' ? done.durationMs : undefined,
      })
      if (turnId === e.turnId) turnId = undefined
      turnsEnded++
      // The next-step box was called in this turn: the list is done once no subagent is at work.
      // Without the box, the desktop app's plan has its step in progress checked off the same way.
      const wrapped = wrappedTurn !== undefined
      wrappedTurn = undefined
      const plan = planList
      if ((wrapped || plan) && e.isAborted !== true)
        void _$.agent
          .list()
          .then((agents) => {
            const all = allDoneAtTurnEnd(wrapped, false, agents, plan)
            if (all) link?.report(all)
          })
          .catch(() => {})
      waiting.turnEnded()
      // Its last call was refused by auto mode: the window asks about it now, in a dialog no hook
      // hears of. Told after what the turn reported, so the turn's end does not close it.
      const card = cardId()
      askAfterTurn(blocked?.turnEnded(e.isAborted === true, card, doing !== undefined), card)
      // One it goes on asking about after other calls, or after the person's answer: by what the
      // window is doing, which may have been told before this.
      if (e.isAborted !== true) lookAfterTurn()
      // A desktop app window not yet switched to the pick (just reloaded, or refused before): now,
      // once this hook has returned.
      void _$.clock.after(0, () => switchPick?.())
      // A newer plugin in the app (C21): reload once while the window is idle, in a terminal window
      // only (a desktop app window refuses it in the person's conversation, 2026-12-01).
      if (autoReloadAllowed(surface) && link?.reloadNow(waiting.size()))
        void _$.command.run({ command: 'reload-plugins' }).catch(() => {})
    }
    return next(e)
  })

  on('prompt.submit', async ($, e, next) => {
    // The window went on with another conversation (told by `classic.SessionStart` already, unless
    // that one never came): first of all, as who is in its people list is that conversation's too.
    if (ended) await goOn?.()
    // "@name ..." for someone in this window's people list (src/at.ts): to them, not to Claude, and not
    // told to the core as a prompt. Before anything else here: it starts no turn and touches none
    // under way.
    const theirs = claim(e, link?.here() ?? [])
    if (theirs) {
      emptyBox = (line) => {
        const look = (left: number) =>
          void $.clock.after(BOX_BACK_MS, async () => {
            const box = await $.prompt.read().catch(() => undefined)
            if (box && box.text.trim() === line.trim())
              await $.prompt.fill({ text: '', mode: 'replace' }).catch(() => {})
            else if (left > 1 && (box?.text ?? '') === '') look(left - 1)
          })
        look(BOX_LOOKS)
      }
      return { drop: await atLines.deliver(theirs) }
    }
    ownTurn = isOwnTurn(e.origin)
    // What the person typed on the computer. A phone's words come back as this plugin's own
    // submission (origin `plugin`), recorded by the core when delivered.
    if (e.origin.kind === 'composer' && !e.command) {
      // The names: a pasted image without one is named by its kind.
      const attachments = (e.attachments ?? []).map((a) => a.filename ?? a.type)
      // The pictures themselves, read now (only while the prompt is in flight), sent after it.
      const pictures =
        link?.coreHere() && e.attachments?.some((a) => a.type === 'image')
          ? await readPictures(
              e.attachments,
              (a) => $.prompt.media(a),
              () => pictureId(Date.now(), Math.random),
            )
          : []
      link?.report({
        kind: 'prompt',
        origin: 'pc',
        text: e.text,
        attachments: attachments.length > 0 ? attachments : undefined,
        images: pictures.length > 0 ? pictures.map((p) => ({ id: p.id, name: p.name })) : undefined,
      })
      for (const p of pictures) void link?.picture(p)
    }
    return next(e)
  }).catch((_$, e, next) => {
    // Without this, Claude Code lets a prompt through when its hook fails or runs out of time
    // (measured, test-log V6): a line for a person would reach Claude. Any other goes on as ever.
    if (next.called) return next(e)
    const theirs = claim(e, link?.here() ?? [])
    return theirs ? { drop: atLines.fallback(theirs) } : next(e)
  })

  // Each model request's tokens, by model (C17): the step's result carries its usage.
  on('turn.step', async function* (_$, e, next) {
    // The main loop's own model and effort, the pick applied, and what was sent reported when it
    // changes. A subagent's request is left as it is.
    let req = e
    if (e.agentId === undefined) {
      const m = models.step(e, link?.coreHere() ?? false)
      if (m.event) link?.report(m.event)
      req = withModel(e, m.pick, e.agentId)
      showPick?.()
    }
    const main = e.agentId === undefined && link?.coreHere() === true
    // What it is doing this moment: the request goes out (thinking), then
    // writing or a tool call as the stream says. Never in the way of the request itself: whatever
    // goes wrong telling it is left untold, and the stream goes on as it was.
    const tell = (make: () => ReturnType<Live['end']>) => {
      if (!main) return
      try {
        const ev = make()
        if (ev) link?.report(ev)
      } catch {
        // not told
      }
    }
    tell(() => live.start(e.turnId, e.index, Date.now()))
    // The words its thinking stream carries, by block: Claude Code's `updates` display puts the
    // lines meant for the person there, said with the step's answer (src/said.ts).
    const notes = new Map<number, string>()
    const stream = next(req)
    try {
      for (;;) {
        const item = await stream.next()
        if (item.done) {
          // What the main loop said in this step, as soon as the step ends (a long turn is not
          // silent until it ends). A subagent's words are its own.
          if (e.agentId === undefined) {
            const words = said.step(e.turnId, e.index, item.value, notesOf(notes))
            if (words) link?.report(words)
            if (words) heard.note(words.text)
          }
          const ev = usageEvent(item.value, e.agentId)
          if (ev) link?.report(ev)
          return item.value
        }
        tell(() => live.chunk(e.turnId, e.index, item.value, Date.now()))
        if (e.agentId === undefined) noteThinking(notes, item.value)
        yield item.value
      }
    } finally {
      // Over, stopped in the middle or failed: the moment is gone either way (after its words).
      tell(() => live.end(e.turnId, e.index, Date.now()))
    }
  })

  // The limits and the session's cost so far (C17).
  on('session.measure', (_$, e, next) => {
    link?.report(measureEvent(e))
    return next(e)
  })

  on('tool.call', async (_$, e, next) => {
    const fields = e as unknown as Record<string, unknown>
    if (waker?.isOwn(e.tool)) return next(e)
    // CouchShip's own tool, answered here so it asks no permission (an answer at tool.call skips
    // the check): the question goes to the core like the next-step box's.
    if (e.tool === ASK_TOOL) {
      const ask = askToolEvent(fields, e.agentId)
      if (ask) link?.report(ask)
      return {
        result: ask
          ? 'Left with CouchShip. End your turn now with your final message.'
          : 'Nothing was left: give a question.',
      }
    }
    // Contacts (src/people.ts): answered here, from the core, so they ask no permission. Only the main
    // loop's: a helper does not hand work to people or deliver it (CC-346).
    const people = peopleTool(e.tool)
    if (people) {
      // Only a call that is plainly the main conversation's (no helper id at all): any id, an empty
      // or odd one included, is taken as a helper's.
      if (e.agentId !== undefined)
        return {
          result: 'Only the main conversation can use this; nothing was done. Leave it to the main conversation.',
        }
      const { tool: _pt, tool_use_id: _pid, agentId: _pa, requestMeta: _pm, ...input } = fields
      const checked = checkInput(people, input)
      if (!checked.ok) return { result: checked.text }
      // Thrown after the call may have gone out: not known whether it was done.
      const a: ToolAnswer = link
        ? await link.peopleTool(people, checked.input, e.tool_use_id).catch((): ToolAnswer => ({ kind: 'unknown' }))
        : { kind: 'away' }
      return { result: toolResult(people, a) }
    }
    // A step only the person can do at the computer: a card on the phones and the Mac (src/at_computer.ts).
    if (e.tool === AT_COMPUTER_TOOL) {
      const step = atComputerEvent(fields, e.agentId)
      if (step) link?.report(step)
      return {
        result: step
          ? 'Left with CouchShip: it shows on their phone and Mac until this window works again. Say it in your reply too, in its own paragraph.'
          : 'Nothing was left: say what to do at the computer.',
      }
    }
    const command = e.tool === 'Bash' && typeof fields.command === 'string' ? fields.command : undefined
    const file = typeof fields.file_path === 'string' ? fields.file_path : undefined
    // What a helper was sent to do, what was searched for.
    const asked =
      e.tool === 'Agent' || e.tool === 'Task' ? fields.description : e.tool === 'WebSearch' ? fields.query : undefined
    const what = typeof asked === 'string' && asked.trim() !== '' ? asked.slice(0, 200) : undefined
    // And the whole of what a helper was sent to do, for the page of the work left running.
    const brief = helperBrief(e.tool, fields)
    link?.report({
      kind: 'tool_start',
      tool: e.tool,
      call_id: e.tool_use_id,
      agent: e.agentId,
      command,
      file,
      what,
      brief,
    })
    const { tool: _t, tool_use_id: _id, agentId: _a, requestMeta: _m, ...args } = fields
    // What it names on the disk, a helper's too (src/looked.ts); taken back when it was refused.
    const names = link?.hasPeople() ? looked(e.tool, e.tool_use_id, args) : []
    for (const n of names) link?.report(n)
    // The desktop app's "New session / Do it here" card, waiting on the computer (src/proposal.ts):
    // the phone and the Mac say so until the call comes back.
    const waitingOffer = waitingOfferEvent(e.tool, fields, e.agentId, e.tool_use_id)
    if (waitingOffer) link?.report(waitingOffer)
    // The call with its dialog, or the person's answer from here when that dialog was left to the
    // window (src/asked.ts): returning then takes the dialog away.
    if (e.agentId === undefined) blocked?.called(e.tool_use_id)
    const call = dialogs.begin(e.tool_use_id, e.tool, args, e.agentId)
    const ran = next(e)
    ran.catch(() => {})
    const first = await Promise.race([ran.then((r) => ({ r })), call.given.then((given) => ({ given }))]).finally(() =>
      call.done(),
    )
    const r = 'r' in first ? first.r : (first.given as Awaited<typeof ran>)
    const refused = 'given' in first && first.given !== undefined && 'deny' in first.given
    stopper?.noteToolResult(r)
    // The call is over (it ran, or was refused) while its card still waits: the person answered on
    // the computer. Claude Code 2.1.322 neither cancels the PermissionRequest hook then nor raises
    // anything sooner (C8, real window); `tool.call` begins before the permission is asked.
    // Matched by tool, subagent and the tool's own arguments (the hook has no tool_use_id).
    waiting.toolEnded(e.tool, args, e.agentId, refused || (r as { isError?: boolean }).isError === true)
    // The desktop app's next-step box with a question ("the window asks you"): the core raises a card when
    // the turn ends, so a person away from the computer can answer from the phone.
    if ((r as { isError?: boolean }).isError !== true) {
      const ask = askEvent(e.tool, fields, e.agentId)
      if (ask) link?.report(ask)
      // The window's own checklist: shown as Claude shows it.
      const steps = checklistEvent(e.tool, fields, r, e.agentId)
      if (steps) link?.report(steps)
      if (steps?.wrap_up) wrappedTurn = turnId ?? true
      if (steps && e.tool !== NEXT_STEP_BOX) planList = e.tool === PLAN_TOOL
    }
    const failed = refused || (r as { isError?: boolean }).isError === true
    if (names.length && refused) {
      const none = notLooked(e.tool_use_id)
      if (none) link?.report(none)
    }
    if (waitingOffer) link?.report({ kind: 'proposal_gone', id: waitingOffer.id })
    // A new task the window offers to split off, and one it withdrew ("suggest a new task", src/proposal.ts).
    const done = r as { text?: unknown; result?: unknown }
    const said = String(done.text ?? done.result ?? '')
    const offered = proposalEvent(e.tool, fields, e.agentId, said, failed)
    if (offered) link?.report(offered)
    const withdrawn = dismissedEvent(e.tool, fields, e.agentId, failed)
    if (withdrawn) link?.report(withdrawn)
    // What the command printed, just before its end: the core keeps it only for the window of a
    // matter someone entrusted to this person, which that person sees (src/output.ts).
    const printed = failed && refused ? undefined : toolOutputEvent(e.tool, e.agentId, e.tool_use_id, r)
    if (printed) link?.report(printed)
    link?.report({
      kind: 'tool_done',
      tool: e.tool,
      call_id: e.tool_use_id,
      is_error: failed,
      background_task: backgroundIdOf(r),
      // A command gone to the background: where its output goes, for its page
      output_file: e.tool === 'Bash' ? backgroundOutputOf(r) : undefined,
      // A picture Claude drew for the person: shown on the computer, so the phone and
      // the Mac draw it too. Only one that was shown: a call refused or failed drew nothing.
      drawing: failed ? undefined : drawingOf(e.tool, fields, e.agentId),
    })
    return r
  })

  // A helper's report on its way to the window: told to the core for the page of
  // the work left running, and passed on untouched (what `next` answers is what is delivered).
  on('agent.report', async (_$, e, next) => {
    const r = await next(e)
    const told = helperReport(e as unknown as { agentId?: unknown; status?: unknown; text?: unknown })
    if (told) link?.report(told)
    return r
  })

  // Before the mode settles a call (C25c): the refusals the person added stop
  // it, in the automatic tier and in Claude Code's own modes that do not ask. CouchShip refuses
  // nothing by itself. Only a clear deny refuses; with the core away, or a hook
  // that fails, the verdict beneath stands. Never an allow from here.
  on('tool.check', async (_$, e, next) => {
    const r = await next(e)
    if (r.decision === 'deny' || !link) return r
    // Allowed with no rule, no hook and not as a read: the mode let it through, nobody is asked,
    // whatever mode was seen last (switched to "Allow all" while Claude was thinking).
    const unasked = r.decision === 'allow' && !r.rule && !r.hook && !e.isReadOnly
    const permission_mode = unasked && asks(mode) ? 'bypassPermissions' : mode
    // `window_mode`: the window's own, never the stand-in above; it is what the task shows (a
    // window in Auto read "Allow all" on the phone).
    const v = await link.check({ tool: e.tool, input: e.input, permission_mode, window_mode: mode })
    return v.kind === 'deny' ? { ...r, decision: 'deny', reason: v.reason } : r
  })

  // The permission mode for `/v1/check`: `tool.check` does not carry
  // it, the classic hooks' inputs do. After every batch of tools too: a switch in the middle of a
  // turn (Shift+Tab, a plan approved into a mode that does not ask) counts from the next request's
  // tools on, not from the next prompt (real window). And at the turn's end: the next
  // turn may start without a prompt (a background command finished).
  // Only from a turn the person started (typed here, or their words handed in by this plugin or the
  // Remote Control bridge): a turn another session's message or a background notice starts is run by
  // Claude Code in the asking mode whatever the window's own is (measured 2026-12-07: a task in Auto
  // read as "Ask every time" after the hand-over note), and says nothing of what the person picked.
  // (So a new task's work is not done in such a turn any more: the note that wakes it asks for
  // nothing, and the person's first words are handed in again as theirs once `ready` says so,
  // src/ready.ts.)
  const sawMode = (e: { agent_id?: string; permission_mode?: string }) => {
    if (e.agent_id === undefined && e.permission_mode && ownTurn) mode = e.permission_mode
  }
  on('classic.UserPromptSubmit', (_$, e, next) => {
    sawMode(e)
    return next(e)
  })
  on('classic.PostToolBatch', (_$, e, next) => {
    sawMode(e)
    return next(e)
  })
  on('classic.Stop', (_$, e, next) => {
    sawMode(e)
    // Work left running as the turn ends (src/behind.ts): the task stays at work until it is done.
    if (e.agent_id === undefined) {
      const behind = backgroundEvent(e)
      if (behind) {
        behindNow = behind
        link?.report(behind)
      }
    }
    return next(e)
  })

  // What the window is doing (Claude Code's own record). A permission it waits on between turns is
  // one no hook hears of: a step auto mode refused, asked about again (src/blocked.ts).
  on('session.state', (_$, e, next) => {
    doing = { status: e.status, waitingFor: e.waitingFor }
    if (e.status === 'waiting') lookAfterTurn()
    return next(e)
  })

  // Auto mode refused a call. Only heard: the refusal stands, Claude reads it as it was.
  on('classic.PermissionDenied', (_$, e, next) => {
    const none = link?.hasPeople() ? notLooked(e.tool_use_id) : null
    if (none) link?.report(none)
    if (e.agent_id === undefined)
      blocked?.refused({ id: e.tool_use_id, tool: e.tool_name, input: e.tool_input, mode: e.permission_mode })
    return next(e)
  })

  on('classic.PermissionRequest', async (_$, e, next) => {
    sawMode(e)
    // The user's own hooks and other plugins first (measured 2026-11-06): only what they leave
    // undecided becomes a card.
    const r = await next(e)
    if (r.decision || !link) return r
    // Stops when the computer answered first (the card's signal), or when Claude Code cancels the hook.
    const card = waiting.add(e.tool_name, e.tool_input, e.agent_id)
    const ac = new AbortController()
    const fromCard = () => ac.abort(card.signal.reason)
    const stop = () => ac.abort('aborted')
    card.signal.addEventListener('abort', fromCard, { once: true })
    next.signal.addEventListener('abort', stop, { once: true })
    const req = {
      tool: e.tool_name,
      input: e.tool_input,
      suggestions: e.permission_suggestions,
      permission_mode: e.permission_mode,
      // A subagent's card: the core tells them apart by this.
      agent: e.agent_id ?? null,
    }
    let raisedId: string | undefined
    try {
      const d = await link.permission(req, ac.signal, (id) => {
        raisedId = id
        dialogs.raised(id, e.tool_name, e.tool_input, e.agent_id)
      })
      // Let go with no decision and nobody answered yet: the window asks in its own dialog. The
      // core makes it a card the phone can answer (with
      // only a phone at hand), and this plugin answers that dialog (src/asked.ts). Asked while the
      // core was away or had not taken this plugin back yet (a few seconds after CouchShip
      // restarted): told once it has, while the dialog is still up.
      if (!d && raisedId && !ac.signal.aborted)
        await link.left(raisedId, req, () => dialogs.open(e.tool_name, e.tool_input, e.agent_id)).catch(() => {})
      return d ? { ...r, decision: d } : r
    } finally {
      card.done()
      card.signal.removeEventListener('abort', fromCard)
      next.signal.removeEventListener('abort', stop)
    }
  })
}
