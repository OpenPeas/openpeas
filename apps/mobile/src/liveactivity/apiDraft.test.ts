// The Live Activity push content-state is consistent on all three sides (state.ts, Swift, the API doc change together).
// Takes the payload sent to Apple from the API doc and checks the fields against LaState and Swift's ContentState / PPLaTop, so a change on one side without the other is caught early.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

const here = path.dirname(new URL(import.meta.url).pathname);
const docs = path.join(here, '../../../../docs');
const swift = readFileSync(path.join(here, '../../ios/CouchShipLiveActivity/PPActivityAttributes.swift'), 'utf8');
const ts = readFileSync(path.join(here, 'state.ts'), 'utf8');

/** The section of the API doc about the Live Activity; falls back to the draft if absent */
function section(): string {
  const acc = readFileSync(path.join(docs, 'api-account.md'), 'utf8');
  const i = acc.indexOf('### 2.9 灵动岛'); // zh-ok: heading in the internal (Chinese) API doc; skipped when the doc is absent
  if (i >= 0) {
    const end = acc.indexOf('\n## ', i);
    return acc.slice(i, end < 0 ? undefined : end);
  }
  const draft = readFileSync(path.join(docs, 'live-activity-api-draft.md'), 'utf8');
  return draft.slice(draft.indexOf('## 4.'));
}

function sample(): any {
  const blocks = [...section().matchAll(/```json\n([\s\S]*?)```/g)].map((m) => m[1]).filter((b) => b.includes('"content-state"'));
  assert.ok(blocks.length, 'the API doc has a json block with content-state');
  return JSON.parse(blocks[0].replace(/…/g, ''));
}

/** Field names in a Swift struct and whether each is optional */
function swiftFields(name: string): Map<string, boolean> {
  const m = swift.match(new RegExp(`struct ${name}[^{]*\\{([\\s\\S]*?)\\n\\s*\\}`));
  assert.ok(m, `${name} exists in Swift`);
  const out = new Map<string, boolean>();
  for (const x of m[1].matchAll(/var (\w+): ([\w\[\]]+)(\?)?/g)) out.set(x[1], !!x[3]);
  return out;
}
/** Field names in a TS type and whether each is optional */
function tsFields(name: string): Map<string, boolean> {
  const m = ts.match(new RegExp(`export type ${name} = \\{([\\s\\S]*?)\\n\\}`));
  assert.ok(m, `${name} exists in state.ts`);
  const out = new Map<string, boolean>();
  for (const x of m[1].matchAll(/^\s+(\w+)(\?)?:/gm)) out.set(x[1], !!x[2]);
  return out;
}

// The API doc is not in the public repo: there is no such file there, so this test is skipped with a stated reason
const noSpec = existsSync(path.join(docs, 'api-account.md')) ? false : 'needs the API doc to check against, which this repo does not have';
test('LA-API1 the API doc example is a liveactivity update; content-state uses only fields LaState has, all required ones are present, no ui', { skip: noSpec }, () => {
  const p = sample();
  assert.equal(p.aps.event, 'update');
  const cs = p.aps['content-state'];
  const fields = tsFields('LaState');
  for (const k of Object.keys(cs)) assert.ok(fields.has(k), `LaState has no ${k}`);
  for (const [k, opt] of fields) if (!opt) assert.ok(k in cs, `missing required ${k}`);
  assert.ok(!('ui' in cs), 'ui exists only on the phone; the server does not send it');
  const top = tsFields('LaTop');
  for (const k of Object.keys(cs.top)) assert.ok(top.has(k), `LaTop has no ${k}`);
  for (const [k, opt] of top) if (!opt) assert.ok(k in cs.top, `top is missing required ${k}`);
});

test('LA-API2 TS and Swift have the same fields and the same optionality (the system decodes the push with Swift; on a mismatch the whole update is dropped)', () => {
  for (const [t, s] of [['LaState', 'ContentState'], ['LaTop', 'PPLaTop']] as const) {
    const a = tsFields(t);
    const b = swiftFields(s);
    assert.deepEqual([...a.keys()].sort(), [...b.keys()].sort(), `${t} / ${s} field names`);
    for (const [k, opt] of a) assert.equal(b.get(k), opt, `${t}.${k} optionality differs`);
  }
});
