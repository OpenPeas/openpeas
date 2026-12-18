// Home (formerly "Waiting for your decision", Pane): which blocks, their positions and buttons (checked against the source).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { noOrphan } from '../../ui/fmt.ts';
import { homeBlocks, homeFailed, homePlaces, homeRecent, homeRunning, openedOf, RECENT_SHOW, runLine, splitAsk, splitRec } from './home.ts';
import { shortProject } from '../../ui/fmt.ts';
import { groupOf, groupOfRow, tasksModel } from '../tasks/model.ts';
import type { Task } from '../../sync/ledger.ts';

const here = path.dirname(new URL(import.meta.url).pathname);
const read = (p: string) => readFileSync(path.resolve(here, p), 'utf8');
const loc = (l: string) => JSON.parse(read(`../../i18n/locales/${l}.json`));
const zh = loc('zh-CN'); // used only where a test checks the zh-CN pack itself
const en = loc('en');
const tr = (key: string, opts: Record<string, unknown> = {}) => {
  const v = key.split('.').reduce((o: any, k) => o?.[k], en);
  if (typeof v !== 'string') throw new Error(`Missing copy ${key}`);
  return v.replace(/\{\{(\w+)\}\}/g, (_: string, k: string) => String(opts[k]));
};
const now = Date.parse('2026-12-01T10:00:00Z');
const ago = (m: number) => new Date(now - m * 60_000).toISOString();
const task = (over: Partial<Task>): Task => ({ id: 't', name: 'Task', project: 'couchship', stage: 'doing', busy: true, window: 'open', tier: 'ask', last_activity: ago(1), ...over }) as Task;

test('Home from top to bottom: waiting for you -> doing -> recent tasks -> today\'s suggestions; absent ones don\'t show, and with nothing at all only the onboarding card remains', () => {
  assert.deepEqual(homeBlocks({ decide: 2, recent: 1, suggest: 3, running: 4 }).blocks, ['decide', 'running', 'recent', 'suggest']);
  const noDecide = homeBlocks({ decide: 0, recent: 1, suggest: 0, running: 2 });
  assert.deepEqual(noDecide.blocks, ['running', 'recent'], 'with nothing waiting for you the whole block is absent and the ones below move up');
  assert.equal(noDecide.empty, false);
  assert.deepEqual(homeBlocks({ decide: 0, recent: 0, suggest: 0, running: 0 }), { blocks: [], empty: true });
  const src = read('PaneScreen.tsx');
  const at = ['<LaterBar', "tr('home.running')", "tr('home.recent')", "tr('home.suggestions')"].map((x) => src.indexOf(x));
  assert.ok(at.every((x, i) => x > 0 && (i === 0 || x > at[i - 1])), 'the page has the same order');
  assert.match(src, /useTopSuggestions\(Infinity\)/, 'suggestions listed in full');
  assert.doesNotMatch(src, /fontSize: 34|tr\('tab\.pane'\)\}<\/Text>/, 'no large title');
});

test('only one waiting item is expanded: the one the user opened stays; after answering, the topmost one answerable in place is expanded; ones that can\'t be opened (plans, releases) don\'t count', () => {
  const rows = [{ id: 'plan', inline: false }, { id: 'a', inline: true }, { id: 'b', inline: true }];
  assert.equal(openedOf(null, rows), 'a');
  assert.equal(openedOf('b', rows), 'b');
  assert.equal(openedOf('b', [{ id: 'new', inline: true }, ...rows]), 'b', 'a newcomer doesn\'t push away the one being looked at');
  assert.equal(openedOf('gone', rows), 'a');
  assert.equal(openedOf(null, [rows[0]]), null);
});

test('the "Doing" row: the ring shows steps done (the one in progress doesn\'t count), the second line says that step and not how long it took; with no checklist it says what it is doing; long silence is written in red', () => {
  const items = ['Read the code', 'Edit the home page', 'Run tests'].map((text, i) => ({ id: `${i}`, text, status: (['completed', 'in_progress', 'pending'] as const)[i] }));
  const row = (t: Task) => homeRunning([t], [], now, tr)[0];
  const withList = task({ checklist: { items, at: ago(3) }, turn_since: ago(24) } as any);
  assert.deepEqual(runLine(withList, row(withList), now, tr), { ring: { n: 1, total: 3 }, sub: 'Edit the home page', bad: false, beat: 'Working' });
  // The last step just started shows 2/3, not 3/3 which looks finished; only when all are done is it 3/3
  const last = items.map((i, k) => ({ ...i, status: k < 2 ? 'completed' : 'in_progress' }));
  assert.deepEqual(runLine(task({ checklist: { items: last, at: ago(3) }, turn_since: ago(24) } as any), row(withList), now, tr).ring, { n: 2, total: 3 });
  const plain = task({ turn_since: ago(24) } as any);
  const p = runLine(plain, row(plain), now, tr);
  assert.equal(p.ring, undefined);
  assert.equal(p.sub, '', 'doesn\'t write "this turn 24 minutes"; "doing" is said by the status row below, not written twice');
  assert.equal(p.beat, 'Working');
  const quiet = task({ last_activity: ago(45), checklist: { items, at: ago(50) }, turn_since: ago(60) } as any);
  assert.equal(runLine(quiet, row(quiet), now, tr).bad, true);
  assert.equal(runLine(quiet, row(quiet), now, tr).sub, row(quiet).status);
});

test('the order of "Doing" follows when this turn started; activity in other windows doesn\'t change positions', () => {
  const at = (a: number, b: number) => homeRunning([task({ id: 'a', turn_since: ago(20), last_activity: ago(a) } as any), task({ id: 'b', turn_since: ago(5), last_activity: ago(b) } as any)], [], now, tr).map((r) => r.id);
  assert.deepEqual(at(0, 3), ['b', 'a']);
  assert.deepEqual(at(3, 0), ['b', 'a']);
});

test('a long question\'s first sentence is the title and the rest fills the line; short ones aren\'t split; the "(Recommended)" of an option is split into a small tag', () => {
  // zh-ok: Chinese sentence splitting and Chinese "(recommended)" tags are the point of these cases
  assert.deepEqual(splitAsk('账号与安全这几页过了吗？'), { head: '账号与安全这几页过了吗？' }); // zh-ok
  const long = splitAsk('App 的「邀请好友」页要不要放现金返现？网站上已经是「分享赚现金」：别人用你的链接注册，第一笔付款的 20% 归你。'); // zh-ok
  assert.equal(long.head, 'App 的「邀请好友」页要不要放现金返现？'); // zh-ok
  assert.equal(long.rest, '网站上已经是「分享赚现金」：别人用你的链接注册，第一笔付款的 20% 归你。'); // zh-ok
  assert.deepEqual(splitAsk('Should version 1.2 ship today? The release notes are ready and all of the checks have passed.'), { head: 'Should version 1.2 ship today?', rest: 'The release notes are ready and all of the checks have passed.' });
  const one = '一句没有标点的很长很长很长很长很长很长很长很长很长很长很长很长很长很长很长的话'; // zh-ok
  assert.deepEqual(splitAsk(one), { head: one });
  assert.deepEqual(splitRec('三个平台都放'), { label: '三个平台都放', rec: false }); // zh-ok
  assert.deepEqual(splitRec('iPhone 不放 (Recommended)'), { label: 'iPhone 不放', rec: true }); // zh-ok
  assert.deepEqual(splitRec('先这样（推荐）'), { label: '先这样', rec: true }); // zh-ok
});

test('a Chinese title\'s last line isn\'t left with a single character: the last three characters are glued together; short ones and ones ending in English are untouched', () => {
  // zh-ok: CJK line-break handling (word joiners between the last characters)
  assert.equal(noOrphan('确认续费少到账积分的会员都补上了'), '确认续费少到账积分的会员都补\u2060上\u2060了'); // zh-ok
  assert.equal(noOrphan('补上了'), '补上了'); // zh-ok
  assert.equal(noOrphan('连着的电脑和设置都还在。'), '连着的电脑和设置都\u2060还\u2060在\u2060。'); // zh-ok
  assert.equal(noOrphan('在电脑上打开 CouchShip，点「唤醒」。'), '在电脑上打开 CouchShip，' + [...'点「唤醒」。'].join('\u2060')); // zh-ok
  assert.equal(noOrphan('回上一页点「让 Ben 查清楚」。'), '回上一页点「让 Ben ' + [...'查清楚」。'].join('\u2060')); // zh-ok
  assert.equal(noOrphan('把任务卡和终端那批改动合进 CouchShip'), '把任务卡和终端那批改动合进 CouchShip'); // zh-ok
});

test('each thing appears only once: ones waiting for you aren\'t listed again in "Doing"; the leading date number is removed from project names', () => {
  const tasks = [task({ id: 'a' }), task({ id: 'b' }), task({ id: 'c', in_window: { waits_for: 'input', place: 'terminal', since: ago(5), why: 'not_here', can_open: false, can_stop: false } } as any)];
  const cards = [{ id: 'q', kind: 'question', task_id: 'b', question: '？', options: [], since: ago(1) } as any];
  assert.deepEqual(homeRunning(tasks, cards, now, tr).map((r) => r.id), ['a']);
  assert.equal(shortProject('261105-PocketPane'), 'PocketPane');
  assert.equal(shortProject('shop-api'), 'shop-api');
  assert.equal(shortProject('20261105'), '20261105', 'a name that is entirely digits is left alone');
});

test('running: only the busy ones; those silent for long (formerly "trouble") come first; ones already waiting for your decision under "one step left for you" aren\'t listed again', () => {
  const tasks = [
    task({ id: 'a', last_activity: ago(2) }),
    task({ id: 'b', last_activity: ago(45) }), // 45 minutes with no activity: red dot
    task({ id: 'c', busy: false, last_activity: ago(1) }), // window open, idle: in "Doing", not in "Running"
    task({ id: 'd', stage: 'committed', busy: false, branch: 'x', committed_at: ago(90) }),
    task({ id: 'e', stage: 'committed', busy: false, branch: 'y', committed_at: ago(30) }),
  ];
  assert.deepEqual(homeRunning(tasks, [], now, tr).map((r) => r.id), ['b', 'a']);
});

test('15.1 / 15.8 the first bottom item is called "Home" with a house icon, the badge is still the count awaiting your decision; the page names "Pane" and "Waiting for your decision" no longer appear', () => {
  // zh-ok: checks the translated tab name in every language
  assert.deepEqual(['zh-CN', 'en', 'ja', 'ko', 'fr', 'es'].map((l) => loc(l).tab.pane), ['首页', 'Home', 'ホーム', '홈', 'Accueil', 'Inicio']); // zh-ok
  const icons = read('../../ui/tabIcons.ts');
  assert.match(icons, /pane: \{ normal: "<svg[^\n]*?data-name=\\"house\\"/, 'the Home icon is a house');
  const nav = read('../../nav/RootNavigator.tsx');
  assert.match(nav, /name="Pane" component=\{PaneScreen\} options=\{\{ title: tr\('tab.pane'\)[^}]*tabBarBadge: cards > 0 \? cards : undefined/);
  const src = read('PaneScreen.tsx');
  assert.doesNotMatch(src, />Pane</, 'the page title no longer hard-codes Pane');
  // zh-ok: the old "Pane" wording must be gone from every language pack
  for (const l of ['zh-CN', 'en', 'ja', 'ko', 'fr', 'es']) assert.doesNotMatch(JSON.stringify(loc(l)), /\bon Pane\b|在 Pane 上|Pane で|Pane에서|sur Pane|en Pane/); // zh-ok
});

test('11.1 / 11.2 the checklist on the conversation page scrolls with the conversation with no scrollbar of its own; the whole thing stays expanded, not collapsed', () => {
  const src = read('../task/TaskDetailScreen.tsx');
  const scroll = src.slice(src.indexOf('<ScrollView\n        ref={scrollRef}'), src.indexOf('</ScrollView>\n\n      <TopBar'));
  assert.ok(scroll.length > 0);
  assert.ok(scroll.indexOf('<ChecklistCard') > scroll.indexOf('timeline.map('), 'the checklist is after the conversation');
  const card = src.slice(src.indexOf('function ChecklistCard'), src.indexOf('const styles = '));
  assert.ok(card.length > 0);
  assert.doesNotMatch(card, /ScrollView|maxHeight|setOpen/);
});

test('the conversation page opens straight to the conversation: no large title, status card, or listed files; the card awaiting your decision is last in the conversation and scrolls with it, not pressed over the conversation; the composer is normally one row, with usage and spend under the task name', () => {
  const src = read('../task/TaskDetailScreen.tsx');
  assert.doesNotMatch(src, /fontSize: 28|FilesCard|StatusLine|UsedSoFar/);
  const scrollEnd = src.indexOf('</ScrollView>\n\n      <TopBar');
  assert.ok(src.indexOf('<DecisionCard') > src.indexOf('<ChecklistCard') && src.indexOf('<DecisionCard') < scrollEnd, 'the decision card is in the scrolling conversation, as the last one');
  assert.match(src, /  input: \{ minHeight: 46, maxHeight: 188,/, 'one row tall, grows when more is written');
  assert.match(src, /<TopBar[\s\S]{0,120}sub=\{sub\}/);
  assert.match(src, /const sub = \[[^\n]*fmtTok\(task\.usage\.tokens\)[^\n]*used\?\.usd/);
});

test('13.1 / 13.2 suggestion details have no "don\'t mention again", leaving Later | Ignore, and the bottom line only explains those two; the phone no longer sends never', () => {
  const src = read('../today/SuggestionScreen.tsx');
  assert.doesNotMatch(src, /today\.never|'never'/);
  assert.match(src, /today\.laterIgnoreNote/);
  // zh-ok: checks the zh-CN translation itself
  assert.equal(zh.today.laterIgnoreNote, '稍后：放到今日页最下面的「稍后做」，一直留着 · 忽略：今天不做，以后可能再建议'); // zh-ok
  assert.equal(zh.today.never, undefined);
  for (const f of ['../today/TodayScreen.tsx', '../today/handled.ts', '../today/MoreScreens.tsx']) assert.doesNotMatch(read(f), /act\([^)]*'never'\)/);
  // "No more reminders" for "time to look back" stays as before (13.5)
  assert.match(read('../today/MoreScreens.tsx'), /stop_reminding/);
  assert.ok(zh.today.stopReminding);
});

test('1.3 / 1.9 Home "waiting for your decision": most recent on top, ones waiting in a window mixed in and none dropped; only a newcomer makes it jump, scrolling to where it is fully visible', async () => {
  const { decideRows, newcomer, landAt } = await import('./home.ts');
  const cards = [50, 40, 30, 20, 10].map((since) => ({ id: `c${since}`, since }));
  const rows = decideRows(cards, [{ id: 'w45', since: 45 }, { id: 'w1', since: 1 }], 3);
  assert.deepEqual(rows.map((r) => (r.card ?? r.window)!.id), ['c50', 'w45', 'c40', 'c30', 'w1']);
  assert.equal(newcomer(null, ['a']), null, 'ones already there when first opened don\'t count');
  assert.equal(newcomer(new Set(), ['a']), 'a');
  assert.equal(newcomer(new Set(['a']), ['c', 'b', 'a']), 'c', 'two arriving at once: jump to the most recent');
  assert.equal(newcomer(new Set(['a', 'b']), ['a']), null, 'answering one doesn\'t count as new');
  assert.equal(landAt(600, 300, 700, 59), 0, 'fits: the status card is also showing');
  assert.equal(landAt(900, 300, 700, 59), 233, 'doesn\'t fit: start from "waiting for your decision"');
  const src = read('PaneScreen.tsx');
  assert.doesNotMatch(src, /newBelow|freshPill/, '"N new, below" is gone');
  for (const l of ['zh-CN', 'en', 'ja', 'ko', 'fr', 'es']) assert.equal(loc(l).pane.newBelow, undefined);
});

test('2.3 / 8.3 options each fill the whole row with just the name and description; the new-task composer is three lines tall, and the self-written box uses the same text', () => {
  const src = read('DecisionCard.tsx');
  const both = read('../../ui/buttons.tsx');
  assert.match(src, /\{v\.options\.map\([\s\S]{0,400}<Option /, 'the same set of buttons as the card expanded on Home');
  const opts = both.slice(both.indexOf('export function Option('), both.indexOf('const styles'));
  assert.ok(opts.length > 0);
  assert.doesNotMatch(opts, /Chevron|borderWidth|numberOfLines/, 'no arrow or border, and the description isn\'t truncated');
  assert.equal((src.match(/writeBox\.own/g) ?? []).length, 2);
  const box = read('../../ui/writeBox.ts');
  assert.match(box, /input: \{ minHeight: 88,[^}]*fontSize: 17/);
});

test('4.6 buttons tapped for you in the conversation show the button\'s text, not the English sent to Claude; ones you typed are shown as is', async () => {
  const { ownText } = await import('../task/ownText.ts');
  const tr = (k: string, o?: Record<string, unknown>) => (o?.main ? `${k}:${o.main}` : k);
  assert.equal(ownText({ who: 'you', via: 'phone', text: 'Go ahead and commit these changes.' }, tr), 'pane.closingAppCommit');
  assert.equal(ownText({ who: 'you', via: 'phone', text: 'Merge perf-home into main.' }, tr), 'pane.closingAppMerge:main');
  assert.equal(ownText({ who: 'you', via: 'pc', text: 'Merge perf-home into main.' }, tr), 'Merge perf-home into main.');
  assert.equal(ownText({ who: 'you', via: 'phone', text: 'Merge the two lists into one. Then test.' }, tr), 'Merge the two lists into one. Then test.');
});

test('4.6 a draft half written is kept; once sent or cleared it\'s gone', async () => {
  const { readDraft, keepDraft } = await import('../../ui/drafts.ts');
  keepDraft('say:t1', 'One more change', false);
  assert.equal(readDraft('say:t1', ''), 'One more change');
  assert.equal(readDraft('say:t2', ''), '');
  keepDraft('say:t1', '', true);
  assert.equal(readDraft('say:t1', ''), '');
});

test('"Handle later": the card doesn\'t count, isn\'t in "waiting for your decision", and is held in one row below; putting it back still sorts by time; all six languages have the text', async () => {
  const { laterCards, laterWindows, waitingCards, waitingCount, waitingInWindow } = await import('./model.ts');
  const q = (id: string, min: number, over: object = {}): any => ({ id, kind: 'question', task_id: id, question: '？', options: [], closing: true, since: ago(min), ...over });
  const cards = [q('a', 600, { later: true }), q('b', 5), q('c', 60), q('d', 30, { later: true }), { id: 'm', kind: 'merge', task_id: 'm', since: ago(1), choices: ['merge'], title: '' } as any];
  assert.deepEqual(waitingCards(cards).map((c) => c.id), ['b', 'c'], 'most recent on top');
  assert.deepEqual(laterCards(cards).map((c) => c.id), ['d', 'a']);
  const iw = (over: object) => ({ waits_for: 'input', place: 'terminal', since: ago(20), why: 'not_here', can_open: false, can_stop: false, ...over }) as any;
  const tasks = [task({ id: 'w1', in_window: iw({}), waiting_in_window: true }), task({ id: 'w2', in_window: iw({ later: true }) }), task({ id: 'a', in_window: iw({}), waiting_in_window: true })];
  assert.deepEqual(waitingInWindow(tasks, cards).map((x) => x.id), ['w1'], 'a card already put in handle later doesn\'t pop up again as a "waiting for you in the window"');
  assert.deepEqual(laterWindows(tasks, cards).map((x) => x.id), ['w2']);
  assert.equal(waitingCount(tasks, cards), 3);
  assert.equal(homeBlocks({ decide: 0, suggest: 0, running: 0 }, 1).empty, false, 'with only handle later left, the "New task" onboarding card doesn\'t show');
  for (const l of ['zh-CN', 'en', 'ja', 'ko', 'fr', 'es']) {
    const d = loc(l);
    for (const k of ['later', 'backToDecide', 'laterRow']) assert.ok(d.pane[k], `${l} pane.${k}`);
    for (const k of ['repeatToday', 'repeatAll']) assert.ok(d.tasks[k], `${l} tasks.${k}`);
    for (const k of ['settledMerged', 'settledGone']) assert.ok(d.detail[k], `${l} detail.${k}`);
  }
});

test('a question settled elsewhere and auto-closed leaves one line in the task', async () => {
  const { buildTimeline, settledLine } = await import('../task/timeline.ts');
  const m: any = { who: 'note', kind: 'settled', outcome: 'merged', text: 'Merge into main and release?', at: ago(5) };
  const items = buildTimeline({ task_id: 't', messages: [m, { ...m, kind: 'whatever' }] } as any, undefined);
  assert.equal(items.length, 1, 'an unrecognized one is still not shown');
  assert.equal(settledLine(m, tr), '\u201cMerge into main and release?\u201d is already merged, no answer needed');
});

test('how far the ring goes: even 0 steps or no checklist gets a small start; the done fraction still advances; all done fills it', async () => {
  const { dialArc, DIAL_START } = await import('./home.ts');
  assert.equal(dialArc(undefined), DIAL_START, 'no checklist');
  assert.equal(dialArc({ n: 0, total: 5 }), DIAL_START, 'not one step done');
  assert.equal(dialArc({ n: 1, total: 40 }), DIAL_START, 'when shorter than that start, at least that start');
  assert.equal(dialArc({ n: 3, total: 6 }), 0.5);
  assert.equal(dialArc({ n: 6, total: 6 }), 1);
});

test('8.1, 8.2, 8.2a, 8.3 when a "doing" card is really working it gets an extra status row (thinking about the next step / running a command) without seconds; none when waiting for you, silent for long, stopped, or the window isn\'t open', () => {
  const items = ['Read the code', 'Edit the home page'].map((text, i) => ({ id: `${i}`, text, status: (['completed', 'in_progress'] as const)[i] }));
  const line = (x: Partial<Task>) => {
    const t = task(x);
    const r = tasksModel([t], [], now, tr).rows[0].row!;
    return runLine(t, r, now, tr);
  };
  // Running a command: "running a command"; thinking: "thinking about the next step". No time in the text
  const cmd = line({ running: { command: 'npm test', since: ago(0.2) }, checklist: { items, at: ago(1) }, turn_since: ago(5) } as any);
  assert.equal(cmd.beat, 'Working · command');
  assert.equal(cmd.sub, 'Edit the home page', 'that step\'s words stay gray, with no circle in front (the status row starts a new line)');
  const think = line({ checklist: { items, at: ago(1) }, turn_since: ago(5) } as any);
  assert.equal(think.beat, 'Working');
  for (const b of [cmd.beat, think.beat]) assert.doesNotMatch(b!, /\d|sec|min/i, 'Home shows no seconds');
  // After a minute the text doesn't change, and the card doesn't redraw
  const t1 = task({ turn_since: ago(5) } as any);
  const r1 = tasksModel([t1], [], now, tr).rows[0].row!;
  assert.equal(runLine(t1, r1, now + 61_000, tr).beat, runLine(t1, r1, now, tr).beat);
  // With no checklist: no longer writing "doing", "running a command" and the status row together (8.3); how many files changed stays as before
  const plain = line({ running: { command: 'ls', since: ago(0.1) }, uncommitted: 3, turn_since: ago(5) } as any);
  assert.equal(plain.sub, '3 files changed');
  assert.equal(plain.beat, 'Working · command');
  // Silent for long: red text as before, no status row (8.2, 8.2a)
  const quiet = line({ last_activity: ago(45), turn_since: ago(60) } as any);
  assert.equal(quiet.bad, true);
  assert.equal(quiet.sub, 'No response for 45 min');
  assert.equal(quiet.beat, undefined);
  assert.equal(line({ quiet_since: ago(40), last_turn_at: ago(60), last_activity: ago(1) } as any).beat, undefined, 'new PC: a running window with no activity for 40 minutes');
  // Waiting for you, stopped, window not open, window stopped on the PC: none
  const iw = { waits_for: 'permission', place: 'background', since: ago(3), why: 'not_here', can_open: true, can_stop: true };
  assert.equal(line({ in_window: iw } as any).beat, undefined);
  assert.equal(line({ waiting_in_window: true } as any).beat, undefined);
  assert.equal(line({ busy: false } as any).beat, undefined);
  assert.equal(line({ window: 'closed' } as any).beat, undefined);
  assert.equal(line({ window: 'stopped' } as any).beat, undefined);
  // With a card waiting for you: not listed in Home "Doing"; the task page row is yellow text and also has no status row
  const card: any = { id: 'c', kind: 'permission', task_id: 't', since: ago(1), choices: ['allow'] };
  const waiting = task({ turn_since: ago(5) } as any);
  assert.equal(homeRunning([waiting], [card], now, tr).length, 0);
  const wr = tasksModel([waiting], [card], now, tr).rows[0].row!;
  assert.equal(wr.dot, 'yellow');
  assert.equal(runLine(waiting, wr, now, tr).beat, undefined);
});

test('8.1 Home cards and task page cards look the same: the status row is drawn by Row\'s beat (a small green circle), not drawn only when the PC is really offline, and not when just opened and not yet connected (checked against the source)', () => {
  const rows = read('HomeRows.tsx');
  const tasks = read('../tasks/TasksScreen.tsx');
  assert.match(rows, /beat=\{off \? undefined : line\.beat\}/);
  assert.match(tasks, /beat=\{ran \|\| offlineSince > 0 \? undefined : line\?\.beat\}/);
  assert.match(rows, /function Beat\(/);
});

test('this turn has stopped but work left in the background is still running: still placed in "Doing", written as waiting for background work; having been done once doesn\'t move it to "one step left for you"', async () => {
  const { heartbeat } = await import('../task/timeline.ts');
  const bg = task({ busy: true, background: { n: 1, what: 'xcodebuild', since: ago(5) }, last_turn_at: ago(20), quiet_since: null } as any);
  const rows = homeRunning([bg], [], now, tr);
  assert.equal(rows.length, 1, 'in "Doing"');
  assert.equal(rows[0].status, 'Working · background', 'the card says just this one line; tap in to see which one');
  assert.equal(rows[0].dot, 'green', 'not the red "silent for long"');
  assert.equal(runLine(bg, rows[0], now, tr).beat, undefined, 'doesn\'t write "thinking about the next step"');
  assert.equal(heartbeat(undefined, bg, now, tr), 'Working · background');
  // Changes were already recorded midway (stage committed): as long as it's still working it stays in "Doing"
  const saved = task({ busy: true, stage: 'committed', background: { n: 1 }, quiet_since: null, last_turn_at: ago(20) } as any);
  assert.equal(homeRunning([saved], [], now, tr).length, 1);
  // Really stopped: not in "Doing", and no longer "one step left for you"
  const done = { ...saved, busy: false, background: null } as Task;
  assert.equal(homeRunning([done], [], now, tr).length, 0);
});

test('no unfinished task is missed -- ones working (including those silent for long and those with only background work left), ones waiting for you in a window, and ones with a card waiting for you are each in exactly one Home block; ones ignored by swiping left aren\'t listed', async () => {
  const { waitingInWindow } = await import('./model.ts');
  const now = Date.now();
  const tasks: Task[] = [
    task({ id: 'run', busy: true }),
    task({ id: 'quiet', busy: true, last_activity: ago(90), quiet_since: ago(90) }),
    task({ id: 'behind', busy: true, background: { n: 1, what: 'subtask' } }),
    task({ id: 'dialog', busy: true, waiting_in_window: true }),
    task({ id: 'carded', busy: true }),
    task({ id: 'hidden', busy: true, hidden: true }),
  ];
  const cards = [{ id: 'c1', kind: 'permission', task_id: 'carded', since: ago(1), choices: ['allow', 'deny'] }] as any[];
  const running = new Set(homeRunning(tasks, cards, now, (k: string) => k).map((r) => r.id));
  const decide = new Set([...cards.map((c) => c.task_id), ...waitingInWindow(tasks, cards).map((t) => t.id)]);
  for (const t of tasks.filter((x) => !x.hidden)) {
    const n = [running.has(t.id), decide.has(t.id)].filter(Boolean).length;
    assert.equal(n, 1, `${t.id} is in ${n} Home blocks`);
  }
  assert.ok(!running.has('hidden') && !decide.has('hidden'));
});

test('recent tasks: sorted by the most recent activity (it used to be start time), 10 shown (it used to be 5), ones already above aren\'t listed again and it fills down, ignored ones aren\'t listed; each is the task page\'s row (consistent with the task page)', () => {
  // Start time is deliberately reversed against the most recent activity: the ordering looks at activity (last_turn_at), not start time
  const t = (id: string, turnMin: number, over: Partial<Task> = {}) => task({ id, name: id, busy: false, started_at: ago(1000 - turnMin), last_turn_at: ago(turnMin), last_activity: ago(turnMin), ...over } as any);
  const tasks = [t('a', 300), t('b', 10), t('c', 60), t('d', 5, { busy: true }), t('e', 120), t('f', 30), t('g', 240), t('h', 20, { hidden: true })];
  const ids = (shown: string[]) => homeRecent(tasks, [], new Set(shown), now, tr).map((r) => r.id);
  assert.equal(RECENT_SHOW, 10);
  assert.deepEqual(ids([]), ['d', 'b', 'f', 'c', 'e', 'g', 'a'], 'by most recent activity, not start time; ignored ones aren\'t listed');
  assert.deepEqual(ids(['d', 'b']), ['f', 'c', 'e', 'g', 'a']);
  // Only 10 are shown when there are more; ones already above fill down to 10
  const more = [...tasks, ...Array.from({ length: 8 }, (_, i) => t(`z${i}`, 400 + i))];
  const ids2 = (shown: string[]) => homeRecent(more, [], new Set(shown), now, tr).map((r) => r.id);
  assert.deepEqual(ids2([]), ['d', 'b', 'f', 'c', 'e', 'g', 'a', 'z0', 'z1', 'z2']);
  assert.deepEqual(ids2(['d', 'b']), ['f', 'c', 'e', 'g', 'a', 'z0', 'z1', 'z2', 'z3', 'z4']);
  const old = [task({ id: 'x', busy: false, last_activity: ago(3) }), task({ id: 'y', busy: false, last_activity: ago(1) })];
  assert.deepEqual(homeRecent(old, [], new Set(), now, tr).map((r) => r.id), ['y', 'x'], 'an old PC doesn\'t carry the time of the most recent start of work: use the last action');
  // Each one's text is exactly the task page's row (the same rowOf): a stopped one has no ring and writes the task page's sentence
  for (const r of homeRecent(tasks, [], new Set(), now, tr)) assert.deepEqual(r, tasksModel([tasks.find((x) => x.id === r.id)!], [], now, tr).rows[0]);
  assert.equal(homeBlocks({ recent: 2 }).empty, false);
  assert.deepEqual(homeBlocks({ running: 1, recent: 3 }).blocks, ['running', 'recent']);
});

test('Home "recent tasks" draws exactly the task page\'s card (checked against the source): no longer the "doing"-style row with a ring', async () => {
  const { readFileSync } = await import('node:fs');
  const src = readFileSync(new URL('./PaneScreen.tsx', import.meta.url), 'utf8');
  const block = src.slice(src.indexOf("title={tr('home.recent')}"), src.indexOf("4. Today's suggestions"));
  assert.match(block, /<TaskListRow /);
  assert.doesNotMatch(block, /<RunRow /);
  const tasksSrc = readFileSync(new URL('../tasks/TasksScreen.tsx', import.meta.url), 'utf8');
  assert.match(tasksSrc, /<TaskListRow r=\{r\}/, 'the task page uses it too');
});

test('Home spacing has only one rule: the first section hugs the usage row, one fixed gap between sections; with only the collapsed "Handle later" left, the next section is separated by just the row gap', async () => {
  const { homeTops, HOME_SECTION_GAP, HOME_ROW_GAP } = await import('./home.ts');
  const gap = HOME_SECTION_GAP - HOME_ROW_GAP;
  assert.deepEqual(homeTops(['decide', 'running', 'recent', 'suggest'], false), { decide: 0, running: gap, recent: gap, suggest: gap });
  assert.deepEqual(homeTops(['running', 'recent'], false), { running: 0, recent: gap }, 'nothing waiting for you: "Doing" is the first section');
  assert.deepEqual(homeTops(['recent', 'suggest'], false), { recent: 0, suggest: gap });
  assert.deepEqual(homeTops(['decide', 'running', 'suggest'], true), { decide: 0, running: 0, suggest: gap }, 'only the "Handle later" row is left');
  assert.deepEqual(homeTops(['decide'], true), { decide: 0 });
  // Any combination: only the first section and the one right after "Handle later" are 0, the rest are all the same
  const all = ['decide', 'running', 'recent', 'suggest'] as const;
  for (let mask = 1; mask < 16; mask++) {
    const b = all.filter((_, i) => mask & (1 << i));
    const t = homeTops([...b], false);
    b.forEach((k, i) => assert.equal(t[k], i === 0 ? 0 : gap, `${b.join(',')} ${k}`));
  }
});

test('in "recent tasks" the same thing that keeps rerunning takes just one row, like the task page (real data: a 30-minute scheduled task filled 5 rows)', async () => {
  const { homeRecent } = await import('./home.ts');
  const now = Date.parse('2026-12-07T20:00:00Z');
  const at = (min: number) => new Date(now - min * 60_000).toISOString();
  const cron = (i: number): Task => ({ id: `c${i}`, name: 'Support duty: fix the bugs the boss reports (every 30 minutes)', project: 'reading-notes', stage: 'no_change', busy: false, window: 'closed', tier: 'official', last_activity: at(i * 30), started_at: at(i * 30) });
  const mine = (id: string, min: number): Task => ({ id, name: `My task ${id}`, project: 'couchship', stage: 'doing', busy: false, window: 'open', tier: 'official', asked: 'Do something', last_activity: at(min), started_at: at(min) });
  const tasks = [cron(1), cron(2), cron(3), cron(4), mine('a', 45), mine('b', 70), mine('c', 200)];
  const rows = homeRecent(tasks, [], new Set(), now, (k: string, o?: any) => `${k}:${o?.n ?? ''}`);
  assert.equal(rows.filter((r) => r.repeat).length, 1);
  assert.deepEqual(rows.filter((r) => !r.repeat).map((r) => r.id), ['a', 'b', 'c']);
});

test('Home\'s "waiting for you" block with a count that isn\'t 0 but nothing drawn (when a just-answered card kept in place collapses) doesn\'t count as a section, and no whole section of space is left below it', async () => {
  const { readFileSync } = await import('node:fs');
  const src = readFileSync(new URL('./PaneScreen.tsx', import.meta.url), 'utf8');
  assert.match(src, /k === 'decide' \? \(nDecide > 0 \|\| nLater > 0 \|\| ignored\.length > 0\) && decideH > 1/);
  assert.match(src, /decideH <= 1 \? \{ marginBottom: -HOME_ROW_GAP \} : null/, 'when empty it doesn\'t even take its own row gap');
});

// ---------- Home drops the "new result" block, folded into "recent tasks" ----------
// Opening one and seeing it doesn't make it disappear from Home, it just updates the read state

test('Home from top to bottom: needs you -> running -> recent tasks -> today\'s suggestions; no "new result" block; blocks with nothing don\'t show', async () => {
  const { HOME_ORDER, homeTops, HOME_SECTION_GAP, HOME_ROW_GAP } = await import('./home.ts');
  assert.deepEqual([...HOME_ORDER], ['decide', 'running', 'recent', 'suggest']);
  assert.deepEqual(homeBlocks({ decide: 1, running: 1, recent: 3, suggest: 1 }).blocks, ['decide', 'running', 'recent', 'suggest']);
  assert.deepEqual(homeBlocks({ recent: 3 }).blocks, ['recent']);
  assert.equal(homeBlocks({}).empty, true, 'all empty still shows the "New task" onboarding');
  const gap = HOME_SECTION_GAP - HOME_ROW_GAP;
  assert.deepEqual(homeTops(['decide', 'running', 'recent'], false), { decide: 0, running: gap, recent: gap });
});

test('unseen ones are listed in "recent tasks": the task page\'s blue-dot card, sorted by most recent activity; once seen they stay in place, only the blue dot is gone; ones already above and ignored ones aren\'t repeated', () => {
  const t = (id: string, min: number, over: Partial<Task> = {}): Task => task({ id, name: id, busy: false, last_turn_at: ago(min), last_activity: ago(min), ...over } as any);
  const card: any = { id: 'c', kind: 'permission', task_id: 'asks', since: ago(1), title: 'Run the tests', command: 'pnpm test', choices: ['allow', 'deny'] };
  const xs: Task[] = [
    t('old', 300, { unseen: true } as any),
    t('new', 5, { unseen: true } as any),
    t('seen', 1),
    t('mid', 30),
    t('busy', 2, { unseen: true, busy: true } as any),
    t('asks', 3, { unseen: true } as any),
    t('hidden', 4, { unseen: true, hidden: true } as any),
  ];
  // What Home passes in as "already above": needs you (asks), running (busy)
  const shown = new Set(['asks', 'busy']);
  const before = homeRecent(xs, [card], shown, now, tr);
  assert.deepEqual(before.map((r) => r.id), ['seen', 'new', 'mid', 'old'], 'unseen and seen ones are mixed and sorted by activity, not a separate block and not placed first');
  const row = (rows: typeof before, id: string) => rows.find((r) => r.id === id)!.row!;
  assert.equal(row(before, 'new').dot, 'blue');
  assert.match(row(before, 'new').status, /^Unread/, 'blue "Unread", followed as before by where it got to');
  assert.equal(row(before, 'seen').dot, 'gray');
  // The card is the task page's: the same rowOf
  for (const r of before) assert.deepEqual(r, tasksModel([xs.find((x) => x.id === r.id)!], [card], now, tr).rows[0]);
  // Opening "new" and seeing it (the PC changes only unseen, not last_turn_at): it stays in its original position, just back to the seen look
  const after = homeRecent(xs.map((x) => (x.id === 'new' ? { ...x, unseen: false } : x)), [card], shown, now, tr);
  assert.deepEqual(after.map((r) => r.id), before.map((r) => r.id), 'seeing it doesn\'t move it or make it disappear');
  assert.notEqual(row(after, 'new').dot, 'blue');
  assert.doesNotMatch(row(after, 'new').status, /Unread/);
});

test('checked against the source: a needs-you card is project -> window title (boldest) -> what you need to do; ones that must be tapped into to answer expand and have "Go answer"; Home has a "Needs you" title, and no "new result" block or "Mark all as seen"', () => {
  const rows = read('./HomeRows.tsx');
  assert.match(rows, /const name = v\.source \|\| title;/, 'the bold text is the window\'s title');
  assert.match(rows, /<Row expands project=\{v\.project\} title=\{name\} time=\{time\} mark="need" tag=\{flat\(need\.head\)\}/);
  assert.match(rows, /home\.goAnswer/);
  assert.match(rows, /home\.moreParts/);
  assert.doesNotMatch(rows, /if \(!v\.inline\) return v\.kind === 'release' \? <Row/, 'ones that must be tapped into to answer are no longer a one-row white card');
  const pane = read('./PaneScreen.tsx');
  assert.match(pane, /title=\{tr\('home\.needYou'\)\}/);
  assert.doesNotMatch(pane, /home\.fresh|home\.seenAll|seenAll|homeFresh|key=\{`fresh-/, 'Home has no "new result" block and no "Mark all as seen"');
  assert.ok(pane.indexOf("tr('home.needYou')") < pane.indexOf("tr('home.running')"), 'needs you is at the very top');
  assert.doesNotMatch(read('../tasks/hide.ts'), /setSeenAll/, 'the "Mark all as seen" path is cleared out together');
  // All six languages have these titles (home.fresh, the small title of the task page's "by status", is still used and kept); "Mark all as seen" is no longer used and cleared
  for (const l of ['zh-CN', 'en', 'ja', 'ko', 'fr', 'es']) {
    for (const k of ['needYou', 'fresh', 'goAnswer', 'goPlan', 'moreParts']) assert.equal(typeof loc(l).home[k], 'string', `${l} home.${k}`);
    assert.equal(loc(l).home.seenAll, undefined, `${l} home.seenAll is cleared`);
    assert.equal(typeof loc(l).tasks.stFresh, 'string', `${l} the "new result" on the card stays as before`);
  }
});

test('"seen" counts only when this page is really in front (checked against the source)', async () => {
  const detail = read('../task/TaskDetailScreen.tsx');
  assert.match(detail, /if \(hasNew && looking && front && !auto\) setSeen\(id\);/, 'under another page, with the app in the background, or auto-opened by iPad doesn\'t count as seen');
  assert.match(read('./PaneScreen.tsx'), /auto: shown !== selected/);
  assert.match(read('../tasks/TasksScreen.tsx'), /auto: shown !== selected/);
});

test('checked against the source: the top row -- online dot, today\'s spend, one ring each for 5 hours and 7 days, the "+" only on Home, and the tab bar has no such slot', () => {
  const rows = read('./HomeRows.tsx');
  const bar = rows.slice(rows.indexOf('export const UsageBar'), rows.indexOf('function QuotaRing('));
  // Today's spend is put back; during the few seconds of connecting it only says how far along it is, not spend and quota
  assert.match(bar, /glanceUsd\(comp\.today_usd, true\)/, 'today\'s spend');
  assert.match(bar, /\{step \? \(\s*<Text[^>]*>\{step\}<\/Text>\s*\) : \(/, 'while still connecting it only says how far along it is');
  // "Today" is written before the amount, one ring for each of the two quotas, followed by "5 hours" and "7 days"
  assert.match(bar, /tr\('usage\.today'\)[\s\S]*?\{money\}/, '"Today" is before the amount');
  assert.match(bar, /<QuotaRing q=\{q5\}[^>]*\/>\s*<Text[^>]*>\{tr\('home\.q5Name'\)\}/, 'one ring for 5 hours');
  assert.match(bar, /<QuotaRing q=\{q7\}[^>]*\/>\s*<Text[^>]*>\{tr\('home\.q7Name'\)\}/, 'one ring for 7 days');
  assert.doesNotMatch(bar, /backAt|outAt/, 'when a quota is used up only the ring turns red, with no reset time written');
  assert.match(bar, /tr\('pane\.quota5h'\)/, 'the screen reader reads the full name');
  // Except for the "+", tapping anywhere goes to usage: the "+" is a sibling of that row, not wrapped in the button that goes to usage
  assert.match(bar, /<\/Pressable>\s*\{pill === 'show' \? <NewTaskRound \/> : <View style=\{styles\.roundSpace\} \/>\}/, 'the first row draws the "+", and the rows below leave the same width');
  assert.match(rows, /function NewTaskRound[\s\S]*?kind="clear"[\s\S]*?height=\{ROUND\}[\s\S]*?color=\{t\.accent\}/, 'the "+" is a 44-point transparent glass round button with an orange plus');
  assert.match(rows, /const ROUND = 44;/);
  assert.match(rows, /navigation\.navigate\('NewTask'\)/);
  assert.match(read('./PaneScreen.tsx'), /pill=\{i === 0 \? 'show' : 'space'\}/);
  for (const f of ['../today/TodayScreen.tsx', '../tasks/TasksScreen.tsx', '../me/MeScreen.tsx']) {
    const src = read(f);
    // The new-task button is only on Home: the Today, Tasks and Me pages don't have it, nor the separate top row; only the status bar's strip of background color stays at the top
    assert.doesNotMatch(src, /NewTaskRound|NewTaskPill/, `${f} has no "+"`);
    assert.doesNotMatch(src, /NewTaskDock|DOCK_H/, `${f} has no separate row`);
    assert.match(src, /<UsageDock top=\{insets\.top\} rows=\{0\}>/, `${f} still has the status bar's strip of color`);
  }
  const nav = read('../../nav/RootNavigator.tsx');
  assert.doesNotMatch(nav, /name="New"/, 'the tab bar has only Home, Today, Tasks, Me');
  assert.match(nav, /name="NewTask" component=\{NewTaskScreen\}/, 'the new-task popup page stays as before');
  for (const lang of ['zh-CN', 'en', 'ja', 'ko', 'fr', 'es']) {
    const j = JSON.parse(read(`../../i18n/locales/${lang}.json`));
    assert.ok(j.home.q5Name && j.home.q7Name, `${lang} has "5 hours" and "7 days"`);
  }
  const zh = JSON.parse(read('../../i18n/locales/zh-CN.json'));
  // zh-ok: checks the zh-CN translation itself
  assert.deepEqual([zh.home.q5Name, zh.home.q7Name], ['5 小时', '7 天']); // zh-ok
  assert.deepEqual([zh.pane.quota5h, zh.pane.quota7d], ['5 小时额度', '每周额度'], '全称不动'); // zh-ok
});

test('checked against the source: the dot sits right in front of the status text in the same color, and the top right keeps only the time, with no space left', () => {
  const rows = read('./HomeRows.tsx');
  const row = rows.slice(rows.indexOf('export function Row('), rows.indexOf('function Beat('));
  // First row: project, pin, time, with no dot after the time (the time goes to the far right, on the same vertical line as the amount)
  const top = row.slice(row.indexOf('<View style={styles.top}>'), row.indexOf('</View>', row.indexOf('{time ? <Text style={[styles.time')));
  assert.doesNotMatch(top, /StatusDot/, 'no more dot at the top right');
  assert.match(top, /styles\.pin[\s\S]*styles\.time/, 'the pin stays to the left of the time as before');
  assert.doesNotMatch(row, /mark !== undefined/, 'ones without a dot no longer take a position');
  assert.match(row, /<Beat text=\{beat\} mark=\{onBeat \? mark : null\} \/>/, 'with a "Running" row, it is drawn in front of that');
  assert.match(row, /mark=\{onBeat \? null : mark\}/, 'otherwise it is drawn in front of the status row');
  assert.match(rows, /<StatusDot mark=\{mark\} color=\{t\.greenText\} \/>/, 'the dot of a running one is the same color as the green text');
  assert.match(rows, /<Led mark=\{mark\} color=\{tag \? \(tagColor \?\? t\.textBody\) : \(color \?\? t\.textSub\)\}>/, 'the dot is the same color as the text that leads');
  // Expanded needs-you card: the dot is in front of "Needs you  Allow", not at the top right
  const open = rows.slice(rows.indexOf('export function OpenCard('), rows.indexOf("export { BigButton }"));
  assert.match(open, /<Led mark="need" color=\{t\.accentText\}>/);
  assert.equal((open.match(/StatusDot/g) ?? []).length, 0);
  // Ignored and split-off ones: the status text is colored like the task page, and the dot follows
  assert.equal((read('../tasks/ListScreens.tsx').match(/tagColor=\{markTone\(t,/g) ?? []).length, 2);
});

test('checked against the source: for a split-off one, every Home block, the task page and ignored ones all write "Split from \'X\'" (this row takes no tap of its own)', () => {
  const pane = read('./PaneScreen.tsx');
  // Needs you (collapsed, expanded, waiting in a window), handle later, running, recent tasks: all pass the parent
  assert.match(pane, /<RunRow [^>]*from=\{parents\.get\(r\.id\)\} \/>/, 'running (added this time)');
  assert.match(pane, /<TaskListRow key=\{`recent-\$\{r\.id\}`\}[^>]*from=\{parents\.get\(r\.id\)\}/, 'recent tasks');
  assert.match(pane, /from=\{parents\.get\(r\.card!\.v\.taskId\)\}/, 'needs you');
  assert.match(pane, /<LaterDecision [^>]*from=\{parents\.get\(v\.taskId\)\}/, 'handle later');
  assert.match(pane, /<LaterWindow [^>]*from=\{parents\.get\(x\.id\)\}/, 'waiting in a window under handle later');
  const rows = read('./HomeRows.tsx');
  const run = rows.slice(rows.indexOf('export const RunRow'), rows.indexOf('export const rowMenu'));
  assert.match(run, /from=\{from\}/);
  // Task page (by time, by project, by status, and search are all this one)
  assert.match(read('../tasks/TasksScreen.tsx'), /<TaskListRow [^>]*from=\{parents\.get\(r\.id\)\}/);
  const hidden = read('../tasks/ListScreens.tsx');
  assert.match(hidden, /<HiddenRow [^>]*from=\{parents\.get\(r\.id\)\} \/>/, 'ignored ones (added this time)');
});

test('checked against the source: the status row on a card no longer goes separately to background details, and the command on the background details page is a dark box showing 3 lines', () => {
  const rows = read('./HomeRows.tsx');
  assert.doesNotMatch(rows, /useOpenBackground|onSub/, 'the row on cards on Home and the task page takes no tap of its own; tapping anywhere goes to the conversation page');
  assert.doesNotMatch(read('../tasks/TasksScreen.tsx'), /useOpenBackground|onSub/);
  const bg = read('../task/BackgroundScreen.tsx');
  assert.match(bg, /<TermBlock command=\{d\.command\} lines=\{3\} \/>/, 'the same dark box as the conversation page, colored, 3 lines shown, tap to see the whole command');
  assert.doesNotMatch(bg, /cmdOpen|bg\.show/, 'no longer collapsed by default');
  for (const lang of ['zh-CN', 'en', 'ja', 'ko', 'fr', 'es']) assert.equal(JSON.parse(read(`../../i18n/locales/${lang}.json`)).bg.show, undefined, `${lang} the no-longer-used "tap to expand" is cleared`);
});

test('needs you is all spread out; running shows 5 first plus "N more", expanding in place and becoming "Collapse"; hidden running ones don\'t enter "recent tasks"', async () => {
  const { RUN_SHOW, homeRunning, homeRecent, decideRows } = await import('./home.ts');
  assert.equal(RUN_SHOW, 5);
  // Needs you 12 cards -> 12 cards
  const cards12 = Array.from({ length: 12 }, (_, i) => ({ id: `c${i}`, since: 100 - i }));
  assert.equal(decideRows(cards12, [], Infinity).length, 12);
  // Running 7: 5 shown; the 2 hidden don't appear in "recent tasks"
  const run = Array.from({ length: 7 }, (_, i) => task({ id: `r${i}`, name: `r${i}`, busy: true, turn_since: ago(i + 1), last_turn_at: ago(i + 1), last_activity: ago(i + 1) } as any));
  const idle = [task({ id: 'idle', name: 'idle', busy: false, last_turn_at: ago(30), last_activity: ago(30) } as any)];
  const rows = homeRunning([...run, ...idle], [], now, tr);
  assert.equal(rows.length, 7);
  assert.equal(rows.slice(0, RUN_SHOW).length, 5, '5 shown first, the other 2 are in "2 more"');
  const recent = homeRecent([...run, ...idle], [], new Set(rows.map((r) => r.id)), now, tr).map((r) => r.id);
  assert.deepEqual(recent, ['idle'], 'the hidden running ones don\'t run into "recent tasks"');
  // Drawing (checked against the source)
  const pane = read('./PaneScreen.tsx');
  assert.match(pane, /\(runOpen \? runningRows : runningRows\.slice\(0, RUN_SHOW\)\)\.map/);
  assert.match(pane, /runningRows\.length > RUN_SHOW \? \(\s*<LaterBar text=\{runOpen \? tr\('today\.less'\) : tr\('pane\.moreLeft', \{ m: runningRows\.length - RUN_SHOW \}\)\}/, 'with 5 or fewer there is no such row; the look is the same as "Handle later"');
  assert.match(pane, /if \(!focused\) setRunOpen\(false\);/, 'leaving Home and coming back restores showing only 5');
  assert.match(pane, /aboveIds\([^\n]*runningRows\.map\(\(r\) => r\.id\)\)/, '"recent tasks" dedupes against all running ones');
  assert.doesNotMatch(pane, /PANE_MAX_CARDS|FRESH_SHOW|HOME_SHOW/, 'needs you has no cap, and the "All" right of the title that only appears when there are many is removed');
  assert.match(pane, /title=\{tr\('home\.running'\)\} \/>/, 'no "All" to the right of the running title');
});

test('checked against the source: "Split from \'X\'" is in the same tone as the project name, takes no tap of its own, isn\'t announced as a link by the screen reader, and tapping it is the same as tapping elsewhere on the card; nowhere passes "tap to go to the parent" any more', () => {
  const rows = read('./HomeRows.tsx');
  const line = rows.slice(rows.indexOf('export function SplitLine'), rows.indexOf('export function RowButton'));
  assert.match(line, /const color = \{ color: t\.textBody \};/, 'the same tone as the project-name row');
  assert.match(rows, /function Project\([^)]*\) \{[\s\S]*?color: t\.textBody/, 'the project-name row uses exactly textBody');
  assert.match(line, /<View pointerEvents="none" style=\{styles\.split\}>/, 'takes no touch, taps land on the card');
  assert.doesNotMatch(line, /Pressable|accessibilityRole="link"|onPress/, 'isn\'t tappable on its own and isn\'t announced as a link');
  assert.match(line, /numberOfLines=\{1\} style=\{\[styles\.splitText, styles\.splitName, \{ color: t\.text, flexShrink: 1 \}\]\}>\{from\.name\}/, 'if too long only the name is truncated (the name is bold and black)');
  assert.match(rows, /splitText: \{ fontSize: 14, lineHeight: 18 \}/, 'font size unchanged');
  for (const f of ['./HomeRows.tsx', './PaneScreen.tsx', './InWindowCard.tsx', '../tasks/TasksScreen.tsx', '../tasks/ListScreens.tsx']) assert.doesNotMatch(read(f), /onFrom/, `${f} no longer has "tap to go to the parent"`);
});

test('checked against the source: the row on the card has the system curved little arrow in front and the parent\'s name bold and black; the parent\'s card says "N split off"; the conversation page has one fixed row below the top bar, tapping it goes back to the parent', () => {
  const rows = read('./HomeRows.tsx');
  const line = rows.slice(rows.indexOf('export function SplitLine'), rows.indexOf('export function KidsLine'));
  assert.match(line, /<Sym name="arrow\.turn\.down\.right"/, 'the system curved little arrow');
  assert.match(rows, /splitName: \{ fontWeight: '600' \}/, 'name bold');
  assert.doesNotMatch(line, /Pressable|onPress/, 'this row on the list still takes no tap of its own');
  const kids = rows.slice(rows.indexOf('export function KidsLine'), rows.indexOf('export function RowButton'));
  assert.match(kids, /if \(!k \|\| k\.running < 1\) return null;/, 'when none of the split-off ones are running any more, it collapses');
  assert.match(kids, /split\.kidsAll[\s\S]*split\.kidsSome/, 'all running, N running (the official sidebar\'s wording)');
  assert.doesNotMatch(kids, /Pressable|onPress/);
  assert.match(rows, /\{from\?\.kids\?\.running \? <KidsLine from=\{from\} \/> : null\}/, 'the parent\'s card in Row draws this row (everywhere that lists tasks goes through Row)');
  const detail = read('../task/TaskDetailScreen.tsx');
  assert.match(detail, /under=\{s\.fromName \? <FromBar name=\{s\.fromName\} onPress=\{\(\) => s\.fromId && openTask\(s\.fromId\)\} \/> : undefined\}/, 'one fixed row below the top bar, tapping it goes to the parent');
  assert.match(detail, /const barH = BAR_H \+ \(s\.fromName \? UNDER_H : 0\);/, 'content starts below that row and isn\'t covered');
  assert.match(detail, /paddingTop: insets\.top \+ barH \+ 12/);
  assert.match(read('../../ui/TopBar.tsx'), /const h = top \+ BAR_H \+ \(under \? UNDER_H : 0\);/, 'the faded section at the top moves down too');
});

test('cards in "Handle later" and ones stuck waiting in a window under "Handle later" are both not listed again in "recent tasks" (same as Mac DecideModel.later)', async () => {
  const { aboveIds } = await import('./home.ts');
  const t = (id: string, min: number, over: Partial<Task> = {}): Task => task({ id, name: id, busy: false, last_turn_at: ago(min), last_activity: ago(min), ...over } as any);
  const laterCard: any = { id: 'c1', kind: 'permission', task_id: 'lc', since: ago(2), title: 'Run the tests', command: 'pnpm test', choices: ['allow', 'deny'], later: true };
  const tasks: Task[] = [
    t('lc', 1),
    t('lw', 2, { in_window: { waits_for: 'input', since: ago(2), later: true } } as any),
    t('ign', 3, { in_window: { waits_for: 'input', since: ago(3), later: true, ignored: true } } as any),
    t('plain', 4),
  ];
  const shown = aboveIds([], tasks, [laterCard], []);
  assert.deepEqual([...shown].sort(), ['lc', 'lw']);
  const recent = homeRecent(tasks, [laterCard], shown, now, tr).map((r) => r.id);
  assert.equal(recent.includes('lc'), false, 'cards in handle later');
  assert.equal(recent.includes('lw'), false, 'ones stuck waiting in a window under handle later');
  assert.deepEqual(recent, ['ign', 'plain'], 'ignored ones aren\'t in handle later, and are still listed');
  // Home uses exactly this
  assert.match(read('./PaneScreen.tsx'), /const shownIds = useMemo\(\s*\(\) => aboveIds\(rows\.map/);
});

test('recent tasks also lists ones backfilled before install, sorted with the others by the time of the last message (reverses the earlier "don\'t list"); the task page lists them as usual', () => {
  const t = (id: string, turnMin: number, over: Partial<Task> = {}) => task({ id, name: id, busy: false, last_turn_at: ago(turnMin), last_activity: ago(turnMin), ...over } as any);
  const tasks = [t('now', 5), t('old', 1, { history: true, window: 'closed' }), t('was', 30)];
  assert.deepEqual(homeRecent(tasks, [], new Set(), now, tr).map((r) => r.id), ['old', 'now', 'was']);
  assert.ok(tasksModel(tasks, [], now, tr).rows.some((r) => r.id === 'old'), 'the task page lists it as usual');
});

// ------------------------------------------------------------ everything on Home has a place

test('everything on Home has a place (waiting for you / handle later / running / recent tasks); the two "can\'t be found anywhere" paths reproduced', async () => {
  const { homePlaces } = await import('./home.ts');
  const t = (id: string, min: number, over: Partial<Task> = {}): Task => task({ id, name: id, busy: false, last_turn_at: ago(min), last_activity: ago(min), ...over } as any);
  const q = (id: string, taskId: string, over: Record<string, unknown> = {}): any => ({ id, kind: 'question', task_id: taskId, question: 'Which one first?', options: [{ id: 'o1', label: 'This one' }], since: ago(3), ...over });
  // A: the card was put into "Handle later" and the window is working again (the PC didn't withdraw the old question card) -- it is in handle later, which is also a block
  // B: the card was ignored and the task carries pre-install history (the old PC didn't clear it) -- it used to be neither in handle later nor in "recent tasks", being dropped as history
  const tasks = [
    t('a', 1, { busy: true, turn_since: ago(1) }),
    t('b', 2, { history: true, window: 'closed' }),
    t('run', 3, { busy: true, turn_since: ago(3) }),
    t('ask', 4),
    t('done', 5),
    t('past', 6, { history: true, window: 'closed' }),
  ];
  const cards = [q('ca', 'a', { later: true }), q('cb', 'b', { later: true, ignored: true }), q('cask', 'ask')];
  const p = homePlaces(tasks, cards, now, tr);
  const placed = new Set([...p.decide, ...p.later, ...p.running, ...p.recent]);
  for (const x of ['a', 'b', 'run', 'ask', 'done', 'past']) assert.ok(placed.has(x), `${x} is in some Home block: ${JSON.stringify(p)}`);
  assert.deepEqual(p.decide, ['ask']);
  assert.deepEqual(p.later, ['a'], 'A is in handle later');
  assert.deepEqual(p.running, ['run'], 'one with a card waiting in handle later doesn\'t count as running (it is still stopped waiting for you)');
  assert.ok(p.recent.includes('b'), 'B: one with a card attached goes into recent tasks');
  assert.ok(p.recent.includes('past'), 'pre-install history also goes into recent tasks');
});

test('just after opening the app, when the PC\'s full set has only reached page one, Home "recent tasks" doesn\'t pop up a window that has been open for days (the old tasks in hand stay in place first)', async () => {
  const { fillTasks, pickShown } = await import('../../sync/firstScreen.ts');
  const day = 86_400_000;
  const t = (id: string, min: number, over: Partial<Task> = {}): Task => task({ id, name: id, busy: false, window: 'closed', last_turn_at: ago(min), last_activity: ago(min), ...over } as any);
  // A window opened days ago and kept open: with an old PC's first page it is ordered ahead of tasks finished today
  const stale = [1, 2, 3].map((n) => t(`old${n}`, (3 * day) / 60_000 + n, { window: 'open' }));
  const today = [1, 2, 3].map((n) => t(`today${n}`, n * 10));
  const first = { epoch: 'e1', version: 900, computer: null, cards: [], tasks: [...stale, ...today] } as any;
  const page1 = { epoch: 'e1', version: 901, computer: null, cards: [], tasks: stale, more: 3 } as any;
  const shown = pickShown(page1, first);
  assert.ok(shown.first, 'not complete, the first-screen copy is still kept');
  const recent = homeRecent(shown.ledger!.tasks, [], new Set(), now, tr).map((r) => r.id);
  assert.deepEqual(recent.slice(0, 3), ['today1', 'today2', 'today3'], `today's come first: ${recent}`);
  // Complete: use the new copy, and the first-screen copy gives way
  const { more: _more, ...done } = { ...page1, tasks: [...stale, ...today] };
  assert.equal(pickShown(done as any, first).first, null);
  // A new generation (the PC rebuilt the ledger and all ids changed): no backfill, still gives way
  assert.equal(pickShown({ ...page1, epoch: 'e2', version: 3 }, first).first, null);
  // Backfilled are only tasks, and only those the new copy doesn't have
  const fresh = { ...page1, tasks: [t('today1', 1, { name: 'New name' })] };
  const filled = fillTasks(fresh, first);
  assert.equal(filled.tasks.find((x) => x.id === 'today1')!.name, 'New name', 'where the new copy has it, use the new one');
  assert.equal(filled.tasks.length, 6);
  assert.deepEqual(filled.cards, []);
});

test('stopped by an error (a login expiry cut off two and they vanished from Home): placed first in "Running" with a red dot "Failed", not written "Closed" or "Done"', () => {
  const cut = task({ id: 'cut', name: 'Unified identity and messaging across servers', asked: 'Do it', busy: false, window: 'closed', uncommitted: 11, unseen: true, failed_at: ago(16), last_turn_at: ago(42) } as any);
  const quiet = task({ id: 'quiet', quiet_since: ago(45), last_turn_at: ago(60), turn_since: ago(60) } as any);
  const run = task({ id: 'run', turn_since: ago(1), last_turn_at: ago(1), quiet_since: ago(0) } as any);
  const all = [run, quiet, cut];
  const rows = homeRunning(all, [], now, tr);
  assert.deepEqual(rows.map((r) => r.id), ['cut', 'quiet', 'run']);
  assert.equal(rows[0].dot, 'fail');
  const l = runLine(cut, rows[0], now, tr);
  assert.deepEqual([l.sub, l.bad, l.beat], ['Failed · 11 files changed', true, undefined]);
  // A thing appears only once; viewing by status and the dot are in the same group
  const at = homePlaces(all, [], now, tr);
  assert.ok(at.running.includes('cut') && !at.recent.includes('cut'));
  assert.equal(groupOf(cut, []), groupOfRow(tasksModel([cut], [], now, tr).rows[0]));
  // Started working again, ignored, archived, a day passed, a card waiting for you: not shown
  const none = new Set<string>();
  for (const over of [{ busy: true }, { hidden: true }, { archived: true }, { failed_at: ago(25 * 60) }, { waiting_in_window: true }]) assert.deepEqual(homeFailed([{ ...cut, ...over } as Task], none, now), [], JSON.stringify(over));
  assert.deepEqual(homeFailed([cut], new Set(['cut']), now), []);
  // Ones that rerun themselves: when a later run started again, the earlier failed one isn't shown; two same-named ones where you spoke don't push each other out
  const auto = (id: string, over: object) => task({ id, name: 'Check every 30 minutes', busy: false, window: 'closed', ...over } as any);
  const first = auto('a1', { failed_at: ago(60), last_turn_at: ago(61) });
  assert.deepEqual(homeFailed([first], none, now), [first]);
  assert.deepEqual(homeFailed([first, auto('a2', { last_turn_at: ago(30) })], none, now), []);
  assert.deepEqual(homeFailed([cut, { ...cut, id: 'same', failed_at: null, last_turn_at: ago(2) } as Task], none, now), [cut]);
});
