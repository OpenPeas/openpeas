// Model names written out from the id. This table is the same one as u19 in crates/core/tests/usage.rs and the Mac's ModelNameTests.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { modelLabel, modelName } from './modelName.ts';

test('a new model not in the price list: the name is written from the id', () => {
  const rows: [string, string][] = [
    ['claude-fable-5-3', 'Fable 5.3'],
    ['claude-fable-6', 'Fable 6'],
    ['claude-mythos-10-1', 'Mythos 10.1'],
    ['claude-fable-5-3[1m]', 'Fable 5.3'],
    ['claude-fable-5-3-20270115', 'Fable 5.3'],
    ['claude-fable-5-3-20270115[1m]', 'Fable 5.3'],
    ['anthropic.claude-fable-5-3', 'Fable 5.3'],
    ['us.anthropic.claude-fable-5-3-20270115-v1:0', 'Fable 5.3'],
    ['claude-3-5-sonnet-20241022', 'Sonnet 3.5'],
    ['claude-nova', 'Nova'],
    ['claude-big-bird-2', 'Big Bird 2'],
    // Not a Claude model id, or one this rule cannot read: as-is
    ['gpt-9', 'gpt-9'],
    ['my-gateway/model.x', 'my-gateway/model.x'],
    ['claude-', 'claude-'],
    ['claude-5-5', 'claude-5-5'],
    ['claude-fable_5', 'claude-fable_5'],
    ['', ''],
  ];
  for (const [id, name] of rows) assert.equal(modelName(id), name, id);
});

test('use the computer\'s name when it gives one; only write from the id when it does not', () => {
  assert.equal(modelLabel('Fable 5.2', 'claude-fable-5-2'), 'Fable 5.2');
  assert.equal(modelLabel(null, 'claude-fable-5-3'), 'Fable 5.3');
  assert.equal(modelLabel('', 'claude-fable-5-3'), 'Fable 5.3');
  assert.equal(modelLabel(undefined, undefined), '');
});
