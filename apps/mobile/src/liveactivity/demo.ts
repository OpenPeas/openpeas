// Dev builds only: switch the Dynamic Island to various states on the simulator and screenshot to compare.
// Usage: xcrun simctl launch --terminate-running-process <device> <bundle id> -laDemo <number> (or openurl 'couchship://la/demo?n=<number>', which shows a confirmation dialog); an unknown number collapses it. No login and no computer needed.
// The content is sample data, not real.
import type { LaState } from './state.ts'

const T = Math.floor(Date.now() / 1000)
const cmdTop = {
  pc_id: 'demo',
  card: 'c1',
  task_id: 't1',
  task: 'Relay reconnect retry',
  since: T - 14 * 60,
  k: 'cmd' as const,
  t: 'Test whether messages survive a dropped connection',
  cmd: 'node chaos.mjs --drop 0.3 --duration 60 --re…',
  act: 'allow' as const,
}

export const DEMO_STATES: Record<string, { note: string; state: LaState }> = {
  '1': { note: 'LIB running a command (3 waiting on you, 1 running)', state: { v: 1, w: 3, r: 1, plain: true, top: cmdTop } },
  '2': { note: 'LIA only running (2)', state: { v: 1, w: 0, r: 2, plain: true, latest: 'Home page redesign' } },
  '3': {
    note: 'LIE single-choice question (3 options)',
    state: {
      v: 1,
      w: 2,
      r: 0,
      plain: true,
      top: {
        pc_id: 'demo',
        card: 'q1',
        task_id: 't2',
        task: 'Home page redesign',
        since: T - 3 * 60,
        k: 'question',
        t: 'Which background color for the home page?',
        act: 'options',
        opts: [
          { id: 'a', label: 'Warm white' },
          { id: 'b', label: 'Light gray' },
          { id: 'c', label: 'Follow system' },
        ],
      },
    },
  },
  '4': {
    note: 'LIG command looks like it carries a secret: only show "Open"',
    state: {
      v: 1,
      w: 3,
      r: 1,
      plain: true,
      top: {
        pc_id: 'demo',
        card: 'c2',
        task_id: 't3',
        task: 'Deploy to test server',
        since: T - 5 * 60,
        k: 'cmd',
        t: 'Deploy to the test server',
        act: 'open',
      },
    },
  },
  '5': {
    note: 'LIJ sending "Allow"',
    state: { v: 1, w: 3, r: 1, plain: true, top: cmdTop, ui: { s: 'sending', card: 'c1', c: 'Allow' } },
  },
  '6': {
    note: 'LIJ did not get through',
    state: { v: 1, w: 3, r: 1, plain: true, top: cmdTop, ui: { s: 'failed', card: 'c1', c: 'Allow' } },
  },
  '7': {
    note: 'LIJ answered while the computer was offline',
    state: { v: 1, w: 3, r: 1, plain: true, top: cmdTop, off: ['*'], ui: { s: 'queued', card: 'c1', c: 'Allow' } },
  },
  '8': {
    note: 'LIJ answered on the computer first',
    state: {
      v: 1,
      w: 3,
      r: 1,
      plain: true,
      top: cmdTop,
      ui: { s: 'handled', card: 'c1', title: 'Run command: Test whether messages survive a dropped connection' },
    },
  },
  '9': { note: 'plaintext off: counts only', state: { v: 1, w: 3, r: 1, plain: false } },
  '12': {
    note: 'task name looks like a secret and is blanked: title reads "a task", the command is dropped, only "Open" is shown',
    state: { v: 1, w: 1, r: 0, plain: true, top: { ...cmdTop, task: '', cmd: undefined, act: 'open' } },
  },
  '10': {
    note: 'two computers, one offline',
    state: { v: 1, w: 3, r: 1, plain: true, top: { ...cmdTop, pc: 'MacBook Pro' }, off: ['Mac mini'] },
  },
  '11': {
    note: 'LIJ expired',
    state: { v: 1, w: 3, r: 1, plain: true, top: cmdTop, ui: { s: 'expired', card: 'c1', c: 'Allow' } },
  },
}
