// The phone (or Mac) changed a task's model and thinking depth. A desktop window really switches for it (`/model`, `/effort`
// apply to this session only); a terminal window leaves its settings alone and adds a line under the prompt box; a plugin reload or a core reconnect loses nothing; a change made on the computer is reported at once.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ModelWatch } from './link.ts'
import { effortName, firstAppleLanguage, langOf, modelName, SWITCHED_LINES, switchedLine } from './switched.ts'

test('MF1 terminal window: the phone chose, the window own setting did not change, add that line; if it was changed on the computer, the core is away, or it equals the choice, say nothing', () => {
  const w = new ModelWatch()
  w.step({ model: 'claude-fable-5-2', effort: 'medium' })
  assert.equal(w.unshown(true, false), undefined, 'nobody chose')
  w.picked({ model: 'claude-opus-5-5', effort: 'max' })
  assert.deepEqual(w.unshown(true, false), { model: 'claude-opus-5-5', effort: 'max' })
  assert.equal(w.unshown(false, false), undefined, 'when the core is away the phone choice is not used and nothing is said')
  // After that every request is sent as chosen, the window own setting stays, and the line stays.
  const r = w.step({ model: 'claude-fable-5-2', effort: 'medium' })
  assert.deepEqual(r.pick, { model: 'claude-opus-5-5', effort: 'max' })
  assert.deepEqual(w.unshown(true, false), { model: 'claude-opus-5-5', effort: 'max' })
  // A terminal window never switches for it.
  assert.deepEqual(w.unshown(true, false), w.unshown(true, false))
  // The user types /model sonnet in the terminal: the phone choice is void and the line is removed.
  w.step({ model: 'claude-sonnet-5-5', effort: 'medium' })
  assert.equal(w.unshown(true, false), undefined)
  // The phone choice is exactly what the window uses now: say nothing.
  w.picked({ model: 'claude-sonnet-5-5', effort: 'medium' })
  assert.equal(w.unshown(true, false), undefined)
})

test('MF2 desktop window: switch for it once (only what differs), a switch made this way does not count as made on the computer, and the phone choice is still used', () => {
  const w = new ModelWatch()
  w.step({ model: 'claude-fable-5-2', effort: 'medium' })
  w.picked({ model: 'claude-opus-5-5', effort: 'max' })
  assert.deepEqual(w.toSwitch(), { model: 'claude-opus-5-5', effort: 'max' })
  assert.equal(w.toSwitch(), undefined, 'switching now, do not switch again')
  assert.equal(w.unshown(true, true), undefined, 'switching now, say nothing')
  // A request comes when /model has arrived but /effort has not: only the model moved toward the choice, which is also its own switch.
  let r = w.step({ model: 'claude-opus-5-5', effort: 'medium' })
  assert.deepEqual(r.pick, { model: 'claude-opus-5-5', effort: 'max' })
  assert.deepEqual(
    r.event,
    { kind: 'model', id: 'claude-opus-5-5', effort: 'max', pc_changed: false },
    'report the choice once, not counted as a change on the computer',
  )
  w.switchDone(true)
  assert.equal(w.toSwitch(), undefined, 'already switched, wait for the next request to see the result')
  r = w.step({ model: 'claude-opus-5-5', effort: 'max' })
  assert.deepEqual(r.pick, { model: 'claude-opus-5-5', effort: 'max' })
  assert.equal(r.event, undefined)
  assert.equal(w.unshown(true, true), undefined)
  assert.equal(w.toSwitch(), undefined, 'the window is already the chosen one')
  // Only the depth: run only /effort.
  w.picked({ effort: 'low' })
  assert.deepEqual(w.toSwitch(), { model: undefined, effort: 'low' })
  // Then the user switches to Haiku in the window: the computer wins.
  w.switchDone(true)
  r = w.step({ model: 'claude-haiku-5-5', effort: 'low' })
  assert.equal(r.pick, undefined)
  assert.equal(r.event?.pc_changed, true)
  assert.equal(w.picking(), false)
})

test('MF3 the desktop window was not switched (the command was refused, or the request after it is still the old one): say so, try again next time it is idle, at most 3 times; say nothing once it worked', () => {
  const w = new ModelWatch()
  w.step({ model: 'claude-fable-5-2', effort: 'medium' })
  w.picked({ model: 'claude-opus-5-5', effort: 'max' })
  w.toSwitch()
  w.switchDone(false)
  assert.deepEqual(w.unshown(true, true), { model: 'claude-opus-5-5', effort: 'max' })
  // Requests still use the chosen one.
  assert.deepEqual(w.step({ model: 'claude-fable-5-2', effort: 'medium' }).pick, {
    model: 'claude-opus-5-5',
    effort: 'max',
  })
  // Second time: the command finished, but the next request still shows the window own old setting, which also counts as not switched.
  assert.deepEqual(w.toSwitch(), { model: 'claude-opus-5-5', effort: 'max' })
  w.switchDone(true)
  assert.equal(w.unshown(true, true), undefined, 'finished: for now treat it as switched')
  w.step({ model: 'claude-fable-5-2', effort: 'medium' })
  assert.deepEqual(w.unshown(true, true), { model: 'claude-opus-5-5', effort: 'max' })
  // Still not switched the third time: stop trying and keep only the line.
  assert.deepEqual(w.toSwitch(), { model: 'claude-opus-5-5', effort: 'max' })
  w.switchDone(false)
  assert.equal(w.toSwitch(), undefined, 'at most 3 times')
  assert.deepEqual(w.unshown(true, true), { model: 'claude-opus-5-5', effort: 'max' })
  // A new choice again: count from the start.
  w.picked({ model: 'claude-sonnet-5-5' })
  assert.deepEqual(w.toSwitch(), { model: 'claude-sonnet-5-5', effort: 'max' })
  w.switchDone(true)
  w.step({ model: 'claude-sonnet-5-5', effort: 'max' })
  assert.equal(w.unshown(true, true), undefined, 'switched: the line disappears')
})

test('MF4 plugin reload: the core hands it over again, and nothing is switched until what the window itself uses has been seen; if the window is already the chosen one (switched last time) do not switch again', () => {
  const w = new ModelWatch()
  w.picked({ model: 'claude-opus-5-5', effort: 'max' })
  assert.equal(w.toSwitch(), undefined, 'the window own setting is not known yet')
  // The very first request is sent as chosen (this request does not quietly go back to the window original).
  const r = w.step({ model: 'claude-opus-5-5', effort: 'max' })
  assert.deepEqual(r.pick, { model: 'claude-opus-5-5', effort: 'max' })
  assert.equal(w.toSwitch(), undefined, 'already switched earlier in the session')
  assert.equal(w.unshown(true, false), undefined)
  assert.equal(w.unshown(true, true), undefined)
  // The core restarts and the same plugin receives the same choice again: do not switch twice.
  w.picked({ model: 'claude-opus-5-5', effort: 'max' })
  assert.equal(w.toSwitch(), undefined)
})

test('MF4b plugin just reloaded, the choice arrived first, the window is still the old one: the first request is sent as chosen; switching only happens after that (the wiring puts it after this turn ends)', () => {
  const w = new ModelWatch()
  w.picked({ model: 'claude-opus-5-5', effort: 'max' })
  assert.equal(w.toSwitch(), undefined, 'the window own setting is not known yet')
  assert.equal(w.unshown(true, true), undefined)
  const r = w.step({ model: 'claude-fable-5-2', effort: 'medium' })
  assert.deepEqual(r.pick, { model: 'claude-opus-5-5', effort: 'max' })
  assert.equal(r.event?.pc_changed, false, 'the first sight of the window own setting does not count as a change on the computer')
  assert.deepEqual(w.toSwitch(), { model: 'claude-opus-5-5', effort: 'max' })
})

test('MF5 the official "model switched" notice: a switch by a person is reported at once and the phone choice is dropped; ones the plugin made itself, automatic fallbacks and resumed sessions do not count', () => {
  const w = new ModelWatch()
  w.step({ model: 'claude-fable-5-2', effort: 'medium' })
  w.picked({ model: 'claude-opus-5-5', effort: 'max' })
  w.toSwitch()
  assert.equal(w.modelSwitched('claude-opus-5-5', 'command'), undefined, 'the /model the plugin ran itself')
  assert.equal(w.modelSwitched('claude-sonnet-5-5', 'auto'), undefined, 'automatic fallback waits for the next request')
  assert.deepEqual(w.modelSwitched('claude-haiku-5-5', 'sdk'), {
    kind: 'model',
    id: 'claude-haiku-5-5',
    effort: 'medium',
    pc_changed: true,
  })
  // The next request does not report again.
  const r = w.step({ model: 'claude-haiku-5-5', effort: 'medium' })
  assert.equal(r.pick, undefined)
  assert.equal(r.event, undefined)
  assert.equal(w.modelSwitched('claude-haiku-5-5', 'picker'), undefined, 'unchanged')
})

test('MF6 the wording of that line: model names written as on the phone, depth written as on the phone, two forms in all six languages', () => {
  assert.equal(modelName('claude-opus-5-5'), 'Opus 5.5')
  assert.equal(modelName('claude-fable-5-2[1m]'), 'Fable 5.2')
  assert.equal(modelName('claude-sonnet-4-5-20250929'), 'Sonnet 4.5')
  assert.equal(modelName('gpt-x'), 'gpt-x')
  assert.equal(effortName('xhigh'), 'XHigh')
  assert.equal(effortName('max'), 'Max')
  assert.equal(
    switchedLine('zh', { model: 'claude-opus-5-5', effort: 'max' }),
    '这个任务在 OpenPeas 里换成了 Opus 5.5 · 思考深度 Max，窗口自己的设置没动', // zh-ok: asserts localized text
  )
  assert.equal(
    switchedLine('zh', { effort: 'low' }, 'claude-fable-5-2'),
    '这个任务在 OpenPeas 里换成了 Fable 5.2 · 思考深度 Low，窗口自己的设置没动', // zh-ok: asserts localized text
  )
  assert.equal(
    switchedLine('zh', { model: 'claude-haiku-5-5' }),
    '这个任务在 OpenPeas 里换成了 Haiku 5.5，窗口自己的设置没动', // zh-ok: asserts localized text
  )
  assert.equal(switchedLine('en', { effort: 'low' }), undefined, 'without the model nothing is said')
  for (const [lang, l] of Object.entries(SWITCHED_LINES)) {
    assert.match(l.both, /\{model\}.*\{effort\}/, lang)
    assert.match(l.model, /\{model\}/, lang)
    assert.doesNotMatch(l.model, /\{effort\}/, lang)
  }
})

test('MF7 which language: the first of the Mac language list, or LANG and the like; an unrecognised one uses English', () => {
  assert.equal(firstAppleLanguage('(\n    "zh-Hans-CN",\n    "en-CN"\n)\n'), 'zh-Hans-CN')
  assert.equal(firstAppleLanguage('(\n    en,\n    ja\n)'), 'en')
  assert.equal(firstAppleLanguage(''), undefined)
  assert.equal(langOf('zh-Hans-CN'), 'zh')
  assert.equal(langOf('zh_CN.UTF-8'), 'zh')
  assert.equal(langOf('ja-JP'), 'ja')
  assert.equal(langOf('ko'), 'ko')
  assert.equal(langOf('fr_FR.UTF-8'), 'fr')
  assert.equal(langOf('es-419'), 'es')
  assert.equal(langOf('de-DE'), 'en')
  assert.equal(langOf(undefined), 'en')
})
