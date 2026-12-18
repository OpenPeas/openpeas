// Waking a session the desktop app has collapsed: the desktop app's tools are called only when the session's own rules already allow it.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { WAKE_TEXT, Waker } from './wake.ts'

const setup = (verdict: string, text: string, failed = false) => {
  const calls: [string, Record<string, unknown>][] = []
  const w: Waker = new Waker({
    check: async () => verdict,
    call: async (tool, input) => {
      assert.equal(w.isOwn(tool), true)
      calls.push([tool, input])
      return { text, failed }
    },
  })
  return { w, calls }
}

test('its own id in the desktop app: ask once and read the local_ id', async () => {
  const { w, calls } = setup('allow', '{\n  "sessionId": "local_5093e8e7-4519",\n  "title": "x"\n}')
  assert.deepEqual(await w.ownId(), { id: 'local_5093e8e7-4519' })
  assert.equal(await w.ownId(), undefined)
  assert.equal(calls.length, 1)
  assert.equal(w.isOwn('mcp__ccd_session_mgmt__get_session'), false)
})

test('anything that needs asking the user is never called', async () => {
  const { w, calls } = setup('ask', '')
  assert.equal(await w.ownId(), undefined)
  assert.equal((await w.wake('local_a')).outcome, 'failed')
  assert.equal(calls.length, 0)
})

test('waking: the words only say that someone is about to speak, without the user original words', async () => {
  const { w, calls } = setup('allow', 'Message delivered to session local_a; its turn has started on it.')
  assert.deepEqual(await w.wake('local_a'), { outcome: 'woken' })
  assert.deepEqual(calls[0]?.[1], { session_id: 'local_a', message: WAKE_TEXT })
})

test('the background gave the words (a new task handed over right after opening): wake with the background words', async () => {
  const { w, calls } = setup('allow', 'Message delivered to session local_a; its turn has started on it.')
  assert.deepEqual(await w.wake('local_a', 'Do the request above.'), { outcome: 'woken' })
  assert.deepEqual(calls[0]?.[1], { session_id: 'local_a', message: 'Do the request above.' })
})

test('the desktop app says it did not arrive: reply failed', async () => {
  const { w } = setup('allow', 'Message not delivered … (delivery: undelivered; message_id: x)')
  assert.equal((await w.wake('local_a')).outcome, 'failed')
  const f = setup('allow', 'boom', true)
  assert.equal((await f.w.wake('local_a')).outcome, 'failed')
})

test('opened from another conversation: carry the id of the parent', async () => {
  const { w } = setup('allow', '{"sessionId": "local_kid-1", "parentSessionId": "local_top-2", "detached": false}')
  assert.deepEqual(await w.ownId(), { id: 'local_kid-1', parent: 'local_top-2' })
})

test('what the collapsed conversations are called now: look them up one by one, skip those not found', async () => {
  const calls: [string, Record<string, unknown>][] = []
  const w: Waker = new Waker({
    check: async () => 'allow',
    call: async (tool, input) => {
      calls.push([tool, input])
      const id = input.session_id
      if (id === 'local_a') return { text: '{"sessionId": "local_a", "title": "  Homepage redesign "}', failed: false }
      return { text: 'Session not found', failed: true }
    },
  })
  assert.deepEqual(await w.titles(['local_a', 'local_gone', 'not-an-id']), [{ id: 'local_a', title: 'Homepage redesign' }])
  assert.deepEqual(calls.map((c) => c[1].session_id), ['local_a', 'local_gone'])
  assert.ok(calls.every((c) => c[0] === 'mcp__ccd_session_mgmt__get_session'))
  // Those that need asking a person: none is looked up
  assert.equal(await setup('ask', '{}').w.titles(['local_a']), undefined)
})

test('archiving an old desktop conversation stuck at the first line: called only when allowed, and only local_ ids are accepted', async () => {
  const { w, calls } = setup('allow', 'Archived local_old.')
  assert.deepEqual(await w.archive('local_old'), { outcome: 'delivered' })
  assert.deepEqual(calls[0], ['mcp__ccd_session_mgmt__archive_session', { session_id: 'local_old' }])
  assert.equal((await w.archive('self')).outcome, 'failed')
  assert.equal(calls.length, 1, 'self would end this very conversation, so it is not called')
  const ask = setup('ask', '')
  assert.deepEqual(await ask.w.archive('local_old'), { outcome: 'failed', message: 'not allowed in this session' })
  assert.equal(ask.calls.length, 0)
  const f = setup('allow', 'no such session', true)
  assert.equal((await f.w.archive('local_old')).outcome, 'failed')
})

test('waking carries the mode the user chose: set it with the desktop app own tool first, then wake', async () => {
  const { w, calls } = setup('allow', 'ok')
  assert.deepEqual(await w.wake('local_a', undefined, 'auto'), { outcome: 'woken' })
  assert.deepEqual(calls.map((c) => c[0]), ['mcp__ccd_session_mgmt__set_session_permission_mode', 'mcp__ccd_session_mgmt__send_message'])
  assert.deepEqual(calls[0]?.[1], { session_id: 'local_a', mode: 'auto' })
})

test('an unknown mode is not set; without a mode it only wakes as before', async () => {
  const { w, calls } = setup('allow', 'ok')
  assert.equal((await w.wake('local_a', undefined, 'whatever')).outcome, 'woken')
  assert.equal((await w.wake('local_a')).outcome, 'woken')
  assert.deepEqual(calls.map((c) => c[0]), ['mcp__ccd_session_mgmt__send_message', 'mcp__ccd_session_mgmt__send_message'])
})

test('starting a new task directly in the desktop app: use the desktop app own "new session", carry the chosen mode, reply with its id', async () => {
  const { w, calls } = setup('allow', 'Started session "Tidy up" (session_id: local_7e022a03-09be, name: x). It runs on its own.')
  assert.deepEqual(await w.start({ cwd: '/p', text: 'Tidy up', mode: 'acceptEdits', worktree: true }), { outcome: 'started', message: 'local_7e022a03-09be' })
  assert.equal(calls[0]?.[0], 'mcp__ccd_session__start_session')
  const i = calls[0]?.[1] as Record<string, unknown>
  assert.deepEqual([i.initiation, i.prompt, i.permission_mode, i.use_worktree, i.cwd, i.context], ['user_asked', 'Tidy up', 'acceptEdits', true, '/p', 'fresh'])
  assert.ok(String(i.background).length >= 80)
})

test('cannot start: one that needs asking a person is not called; if the desktop app refuses or gives no id, reply failed', async () => {
  const ask = setup('ask', '')
  assert.equal((await ask.w.start({ cwd: '/p', text: 'x', mode: 'auto', worktree: false })).outcome, 'failed')
  assert.equal(ask.calls.length, 0)
  assert.equal((await setup('allow', 'refused', true).w.start({ cwd: '/p', text: 'x', mode: 'auto', worktree: false })).outcome, 'failed')
  assert.equal((await setup('allow', 'ok').w.start({ cwd: '/p', text: 'x', mode: 'whatever', worktree: false })).outcome, 'failed')
})

test('in an Auto window, starting a new session is left to the official judgement (no asking) and goes ahead; one a rule or hook needs to ask a person about is not called', async () => {
  const mk = (verdict: string, mode: string | undefined) => {
    const calls: string[] = []
    const w: Waker = new Waker({ check: async () => verdict, mode: () => mode, call: async (tool) => (calls.push(tool), { text: 'Started (session_id: local_n1)', failed: false }) })
    return { w, calls }
  }
  const o = { cwd: '/p', text: 'x', mode: 'auto', worktree: true }
  assert.equal((await mk('ask', 'auto').w.start(o)).outcome, 'started')
  assert.equal((await mk('ask', 'default').w.start(o)).outcome, 'failed')
  assert.equal((await mk('ask-person', 'auto').w.start(o)).outcome, 'failed')
  // Other tools as before: called only when explicitly allowed
  const m = mk('ask', 'auto')
  assert.equal((await m.w.wake('local_a')).outcome, 'failed')
  assert.equal(m.calls.length, 0)
})

test('when raising the mode of another session needs the consent of a person: still wake, leave the consent box to the desktop app to ask, and do not wait for it', async () => {
  const calls: string[] = []
  const w: Waker = new Waker({
    check: async (tool) => (tool === 'mcp__ccd_session_mgmt__set_session_permission_mode' ? 'ask' : 'allow'),
    call: async (tool) => (calls.push(tool), { text: 'ok', failed: false }),
  })
  assert.deepEqual(await w.wake('local_a', undefined, 'auto'), { outcome: 'woken', message: 'mode asked' })
  assert.deepEqual(calls, ['mcp__ccd_session_mgmt__send_message', 'mcp__ccd_session_mgmt__set_session_permission_mode'])
})
