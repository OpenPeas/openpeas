import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { StackActions, StackRouter, CommonActions } from '@react-navigation/routers';
import { parseLaUrl } from '../liveactivity/url.ts';
import { BACK_TO_MS, backTo, keepOf, leftFor, stays, topOf } from './where.ts';

const st = (...names: string[]) => ({ index: names.length - 1, routes: names.map((name, i) => ({ key: `${name}${i}`, name, params: name === 'TaskDetail' ? { id: 'pc::t1', from: 'Home' } : undefined })) });

test('tapping the blank area of the lock screen card or the Dynamic Island: stay on the page it was on; "Open" still goes to the home page, the tasks page, or that item', () => {
  assert.equal(stays(parseLaUrl('couchship://la/back')!), true);
  for (const u of ['couchship://la/pane', 'couchship://la/tasks', 'couchship://la/task?id=a']) assert.equal(stays(parseLaUrl(u)!), false);
  const swift = readFileSync(new URL('../../ios/CouchShipLiveActivity/LiveActivityViews.swift', import.meta.url), 'utf8');
  const urls = [...swift.matchAll(/\.widgetURL\((.*?)\)/g)].map((m) => m[1]);
  assert.deepEqual(urls, ['model.backURL', 'model.backURL']); // blank area of the lock screen card and the Dynamic Island
  assert.match(swift, /backURL: URL \{ URL\(string: "couchship:\/\/la\/back"\)! \}/);
});

test('going to the home page pops back to the bottom layer instead of stacking a new home page on top', () => {
  const router = StackRouter({});
  const o = { routeNames: ['Root', 'TaskDetail'], routeParamList: {}, routeGetIdList: {} } as any;
  const s: any = { ...st('Root', 'TaskDetail'), key: 'k', type: 'stack', stale: false, routeNames: o.routeNames, preloadedRoutes: [] };
  const names = (x: any) => x.routes.map((r: any) => r.name);
  assert.deepEqual(names(router.getStateForAction(s, CommonActions.navigate('Root', {}) as any, o)), ['Root', 'TaskDetail', 'Root']); // this is how it used to stack up
  assert.deepEqual(names(router.getStateForAction(s, CommonActions.navigate('Root', {}, { pop: true }) as any, o)), ['Root']);
  // every place in the phone that goes to a tab must carry pop
  for (const f of ['../nav/RootNavigator.tsx', '../screens/home/askNav.ts', '../screens/ask/AskDetailScreen.tsx']) {
    const src = readFileSync(new URL(f, import.meta.url), 'utf8');
    for (const line of src.split('\n').filter((l) => l.includes("navigate('Root'"))) assert.match(line, /pop: true/, `${f}：${line.trim()}`);
  }
  void StackActions;
});

test('full-screen swipe right to go back: turned off on every page after connecting (swiping from the edge works as before)', () => {
  const src = readFileSync(new URL('./RootNavigator.tsx', import.meta.url), 'utf8');
  const main = src.split('\n').find((l) => l.includes('key="main"'))!;
  assert.match(main, /fullScreenGestureEnabled: false/);
});

test('how it was left: only record returning from an inner page to the tab level', () => {
  const m = (why: string, at = 1000) => ({ why, at });
  assert.equal(leftFor(st('Root', 'TaskDetail'), st('Root'), m('go_back'), 1010), 'nav.taskdetail.go_back');
  assert.equal(leftFor(st('Root', 'TaskDetail'), st('Root'), m('card'), 1010), 'nav.taskdetail.card');
  assert.equal(leftFor(st('Root', 'TaskDetail'), st('Root'), m('go_back'), 9000), 'nav.taskdetail.reset'); // an earlier action does not count
  assert.equal(leftFor(st('Root', 'TaskDetail'), st('Root'), null, 1000), 'nav.taskdetail.reset');
  assert.equal(leftFor(st('Root', 'TaskDetail', 'Diff'), st('Root', 'TaskDetail'), m('go_back'), 1010), null);
  assert.equal(leftFor(st('Root'), st('Root', 'TaskDetail'), m('navigate'), 1010), null);
  assert.equal(leftFor(undefined, st('Root'), null, 1000), null);
});

test('closed by the system and reopened: within half an hour return to that conversation with the home page underneath; other pages, stale ones and broken ones do not return', () => {
  const now = 5_000_000_000_000;
  const k = keepOf(st('Root', 'TaskDetail'), now)!;
  assert.deepEqual(k, { at: now, id: 'pc::t1', from: 'Home' });
  const b = backTo(JSON.stringify(k), now + 60_000)!;
  assert.deepEqual(b.routes.map((r) => r.name), ['Root', 'TaskDetail']);
  assert.equal(topOf(b)!.params.id, 'pc::t1');
  assert.equal(backTo(JSON.stringify(k), now + BACK_TO_MS + 1), undefined);
  assert.equal(backTo(JSON.stringify(k), now - 1), undefined); // the phone clock was set back
  for (const bad of [null, '', '{', '{}', '{"at":1}', 'null']) assert.equal(backTo(bad, now), undefined);
  assert.equal(keepOf(st('Root'), now), null);
  assert.equal(keepOf(st('Root', 'ContactChat'), now), null);
  assert.equal(keepOf({ index: 1, routes: [{ name: 'Root' }, { name: 'TaskDetail', params: { opening: 'x' } }] }, now), null); // a new task just sent and not yet numbered
});
