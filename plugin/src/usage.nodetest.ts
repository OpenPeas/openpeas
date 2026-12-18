// The plugin reports usage to the core. The turn.step result carries the usage of this request (with the model), and session.measure has the quota and cost
// (official types 2.1.322: TurnStepResult.usage = ModelUsage & { model }；SessionMeasureInput.rateLimits、cost.usd）。

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { measureEvent, usageEvent } from './usage.ts'

test('UG1 usage of one request: the model and the four kinds of token are reported as they are; sub-tasks carry an id; no usage means no report; no model name still reports tokens', () => {
  assert.deepEqual(
    usageEvent(
      {
        usage: {
          model: 'claude-sonnet-5-5',
          input_tokens: 10,
          output_tokens: 5,
          cache_read_input_tokens: 100,
          cache_creation_input_tokens: 2,
        },
      },
      'a1',
    ),
    {
      kind: 'usage',
      model: 'claude-sonnet-5-5',
      input_tokens: 10,
      output_tokens: 5,
      cache_read_input_tokens: 100,
      cache_creation_input_tokens: 2,
      agent: 'a1',
    },
  )
  assert.equal(usageEvent({ usage: null }, undefined), null)
  assert.equal(usageEvent({}, undefined), null)
  // schema 2: without a model name tokens are still counted, only the per-model breakdown is missing.
  assert.deepEqual(usageEvent({ usage: { input_tokens: 1 } }, undefined), {
    kind: 'usage',
    model: '',
    input_tokens: 1,
    output_tokens: 0,
    cache_read_input_tokens: 0,
    cache_creation_input_tokens: 0,
  })
})

test('UG2 quota and cost: the official names are converted to the core ones; without a cost it is not carried', () => {
  assert.deepEqual(
    measureEvent({
      rateLimits: [
        { kind: 'five_hour', percentUsed: 38, resetsAt: '2026-11-11T05:00:00Z' },
        { kind: 'seven_day', percentUsed: 12 },
      ],
      cost: { usd: 1.25 },
    }),
    {
      kind: 'measure',
      rate_limits: [
        { kind: 'five_hour', percent_used: 38, resets_at: '2026-11-11T05:00:00Z' },
        { kind: 'seven_day', percent_used: 12 },
      ],
      cost_usd: 1.25,
    },
  )
  assert.deepEqual(measureEvent({ rateLimits: [] }), { kind: 'measure', rate_limits: [] })
})

test('UG2b quota kinds it does not recognise are reported as they are too: which kinds exist is up to Claude Code', () => {
  // The kind name is made up: measured subscription accounts have only five_hour and seven_day, and the third kind the documentation names is the gateway spend_limit
  assert.deepEqual(
    measureEvent({
      rateLimits: [
        { kind: 'five_hour', percentUsed: 54, resetsAt: '2026-12-07T11:30:00.000Z' },
        { kind: 'spend_limit', percentUsed: 130.4, resetsAt: '2027-01-01T00:00:00.000Z' },
        { kind: 'seven_day_fable', percentUsed: 91.2 },
        'not a window',
        null,
      ],
    }),
    {
      kind: 'measure',
      rate_limits: [
        { kind: 'five_hour', percent_used: 54, resets_at: '2026-12-07T11:30:00.000Z' },
        { kind: 'spend_limit', percent_used: 130.4, resets_at: '2027-01-01T00:00:00.000Z' },
        { kind: 'seven_day_fable', percent_used: 91.2 },
      ],
    },
  )
})
