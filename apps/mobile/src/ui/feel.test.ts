// Haptic rules: the five kinds match the native side, generic buttons do not vibrate by default, and which kind each interaction falls under.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { FEEL_WIRE, FEELS } from './feel.ts';

const here = path.dirname(new URL(import.meta.url).pathname);
const read = (p: string) => readFileSync(path.resolve(here, p), 'utf8');
const walk = (dir: string): string[] =>
  readdirSync(dir).flatMap((n) => {
    const f = path.join(dir, n);
    return statSync(f).isDirectory() ? walk(f) : /\.tsx?$/.test(n) && !/\.test\.ts$/.test(n) ? [f] : [];
  });
const SRC = path.resolve(here, '..');
const files = walk(SRC).map((f) => ({ rel: path.relative(SRC, f), text: readFileSync(f, 'utf8') }));

test('FL-1 only five kinds, named by purpose; the five names handed to native are recognised on both sides', () => {
  assert.deepEqual([...FEELS], ['pick', 'done', 'big', 'warn', 'fail']);
  assert.deepEqual(FEEL_WIRE, { pick: 'select', done: 'done', big: 'success', warn: 'warn', fail: 'error' });
  const swift = read('../../ios/CouchShip/PPNative.swift');
  const kotlin = read('../../android/app/src/main/java/com/contrarian/couchship/haptics/HapticsModule.kt');
  for (const wire of Object.values(FEEL_WIRE)) {
    assert.ok(swift.includes(`case "${wire}":`), `iPhone recognises ${wire}`);
    assert.ok(kotlin.includes(`"${wire}" ->`), `Android recognises ${wire}`);
  }
  // iPhone maps to the system's five
  assert.match(swift, /case "select": UISelectionFeedbackGenerator\(\)\.selectionChanged\(\)/);
  assert.match(swift, /case "done": UIImpactFeedbackGenerator\(style: \.medium\)\.impactOccurred\(\)/);
  assert.match(swift, /case "success": UINotificationFeedbackGenerator\(\)\.notificationOccurred\(\.success\)/);
  assert.match(swift, /case "warn": UINotificationFeedbackGenerator\(\)\.notificationOccurred\(\.warning\)/);
  assert.match(swift, /case "error": UINotificationFeedbackGenerator\(\)\.notificationOccurred\(\.error\)/);
  assert.doesNotMatch(swift, /case "tap":/, 'the old light tap was removed');
  assert.match(read('../../android/app/src/main/java/com/contrarian/couchship/MainApplication.kt'), /add\(HapticsPackage\(\)\)/);
});

test('FL-2 the whole app uses only these five: not one old name is left, and nothing bypasses haptic to vibrate directly', () => {
  for (const f of files) {
    assert.doesNotMatch(f.text, /haptic\('(select|tap|success|error)'\)/, `${f.rel} still uses the old haptics`);
    for (const m of f.text.matchAll(/haptic\('([a-z]+)'\)/g)) assert.ok((FEELS as readonly string[]).includes(m[1]), `${f.rel} haptic('${m[1]}')`);
    for (const m of f.text.matchAll(/\bfeel="([a-z]+)"/g)) assert.ok((FEELS as readonly string[]).includes(m[1]), `${f.rel} feel="${m[1]}"`);
    // the only place that really vibrates is haptic in native.tsx (the one in feel.ts is explanatory text)
    if (![path.join('ui', 'native.tsx'), path.join('ui', 'feel.ts')].includes(f.rel)) assert.doesNotMatch(f.text, /PPHaptics\??\.play/, `${f.rel} vibrates directly`);
  }
});

test('FL-3 generic buttons do not vibrate themselves: they vibrate only where the place that uses them states which kind (feel)', () => {
  for (const f of ['./buttons.tsx', './gel.tsx', './composer.tsx', './menu.tsx']) {
    const text = read(f);
    const calls = [...text.matchAll(/haptic\(([^)]*)\)/g)].map((m) => m[1]);
    assert.ok(calls.length > 0, f);
    for (const c of calls) assert.equal(c, 'feel', `${f}: only haptic(feel) is allowed, not a hard-coded kind`);
    assert.match(text, /feel && haptic\(feel\)/, `${f}: no vibration when feel is not given`);
  }
  // the long round button (PillButton, the Button that wraps it, and the "confirm" popup) likewise: it does not vibrate itself, and only vibrates where the place that uses it gives feel
  const kit = read('./kit.tsx');
  assert.match(kit, /onPress=\{onPress \? \(\) => \(feel && haptic\(feel\), onPress\(\)\) : undefined\}/);
  assert.deepEqual([...kit.matchAll(/haptic\(([^)]*)\)/g)].map((m) => m[1]), ['feel'], 'kit.tsx may have only this one haptic(feel)');
  assert.match(kit, /<PillButton label=\{confirm\}[^\n]*feel=\{feel\} \/>/, 'the confirm of the "confirm" popup: stated by the place that opens the popup');
  assert.doesNotMatch(kit, /<PillButton label=\{cancel \?\? tr\('common\.cancel'\)\}[^\n]*feel/, 'cancel is walking');
  // the small button at the right of a row and every item of a long-press menu likewise are stated by the place that uses them
  assert.match(read('../screens/pane/HomeRows.tsx'), /export function RowButton\(\{ label, onPress, disabled, status, feel \}/);
  assert.match(read('./native.tsx'), /const feel = items\.find\(\(x\) => x\.id === id\)\?\.feel;\s*if \(feel\) haptic\(feel\);/);
});

// interaction -> haptic. Each row: in which file, a small piece of code that identifies the interaction, and which kind it should be (null = no vibration, and that piece must contain no vibration).
const TABLE: [string, RegExp, string | null, string][] = [
  // walking: no vibration
  ['ui/Term.tsx', /const toggle = \(\) => \(animateNextLayout\(\), setAll/, null, 'tap to expand a command (a tap on the text or on blank space are both this)'],
  ['ui/TopBar.tsx', /onPress=\{onBack\}/, null, 'back'],
  ['screens/pane/HomeRows.tsx', /<Btn kind="clear"[^\n]*onPress=\{\(\) => navigation\.navigate\('NewTask'\)\}[^\n]*\/>/, null, 'tap the "+" at the top of the home page (glass round button)'],
  ['screens/pane/EmptyHome.tsx', /onPress=\{\(\) => navigation\.navigate\('NewTask', \{ projectId: p\.id \}\)\}/, null, 'tap a project to start a new task'],
  ['screens/tasks/TasksScreen.tsx', /label=\{tr\('tasks\.cancel'\)\} onPress=/, null, 'cancel search'],
  // choosing something: pick
  ['screens/task/PhotoPicker.tsx', /haptic\('pick'\);\s*setNote\(null\)/, 'pick', 'tick a photo'],
  ['screens/newtask/NewTaskScreen.tsx', /const pick = \(p: ProjectRow\) => \(haptic\('pick'\)/, 'pick', 'choose a project (whole-page list)'],
  ['screens/newtask/NewTaskScreen.tsx', /accessibilityRole="switch"[^\n]*haptic\('pick'\)/, 'pick', 'switch (the self-drawn kind)'],
  ['screens/task/ModelCorner.tsx', /<MenuButton items=\{items\}[^\n]*feel="pick"/, 'pick', 'choose model and thinking depth'],
  ['screens/tasks/TasksScreen.tsx', /<MenuButton\s+feel="pick"/, 'pick', 'toggle by time / by project / by status'],
  ['screens/pane/DecisionCard.tsx', /onPress=\{\(\) => \(haptic\('pick'\), set\(i,/, 'pick', 'choose an answer option (not sent yet)'],
  // the two stirrings on its side: a light "tick" (an exception)
  ['screens/task/TaskDetailScreen.tsx', /if \(buzz && looking && AppState\.currentState === 'active' && gotBuzz\(Date\.now\(\)\)\) haptic\('pick'\)/, 'pick', 'a green tick appears: "the window received it"'],
  ['screens/task/TaskDetailScreen.tsx', /if \(r\.buzz && looking && front\) haptic\('pick'\)/, 'pick', 'the first time Claude speaks this turn'],
  // walking inside long round buttons: no vibration
  ['ui/ErrorGuard.tsx', /<PillButton label=\{tr\('oops\.again'\)\}[^\n]*\/>/, null, 'error page "Try again"'],
  ['screens/pane/EmptyHome.tsx', /<PillButton kind="primary" label=\{tr\('pane\.newTask'\)\}[^\n]*\/>/, null, 'tap "New task" on the empty home page'],
  ['screens/tasks/TasksScreen.tsx', /<PillButton kind="primary" label=\{tr\('pane\.newTask'\)\}[^\n]*\/>/, null, 'tap "New task" when the tasks page is empty'],
  ['screens/me/AccountScreen.tsx', /<PillButton label=\{tr\('pairing\.logoutKeep'\)\}[^\n]*\/>/, null, '"Not yet" in the sign-out popup'],
  ['screens/me/DeleteAccountScreen.tsx', /<PillButton danger label=\{tr\('me\.deleteAccount'\)\}[^\n]*\/>/, null, '"Delete account" only opens the confirmation; the vibration is at the confirming tap'],
  ['screens/me/AboutScreen.tsx', /<PillButton label=\{tr\('about\.errorsSend'\)\}[^\n]*\/>/, null, 'send the error log (opens the system share)'],
  ['screens/task/DiffScreen.tsx', /<PillButton compact[^\n]*\/>/, null, 'expand a file on the changes page'],
  ['screens/pairing/PairingSheets.tsx', /<PillButton label=\{tr\('notice\.ok'\)\}[^\n]*\/>/, null, '"Got it" in the new-phone sign-in notice'],
  ['screens/pairing/DemoScreen.tsx', /<PillButton label=\{tr\('common\.back'\)\}[^\n]*\/>/, null, 'back on the demo page'],
  // decided something, a big thing: big
  ['screens/newtask/NewTaskScreen.tsx', /haptic\('big'\);\s*Keyboard\.dismiss\(\)/, 'big', 'new task sent'],
  ['screens/tasks/TasksScreen.tsx', /if \(!c\.action\) return;\s*haptic\('big'\)/, 'big', 'tap merge on the tasks page'],
  ['screens/pane/useAnswering.ts', /haptic\(v\.kind === 'merge' \|\| v\.kind === 'release' \? 'big' : 'done'\)/, 'big', 'tap merge or release on a card (other answers are done)'],
  // decided something, a small thing: done
  ['screens/task/TaskDetailScreen.tsx', /haptic\('done'\);\s*\/\/ Images, files and text appear together/, 'done', 'send a sentence in a conversation'],
  ['screens/task/PhotoPicker.tsx', /haptic\('done'\);\s*\/\/ "Add" tapped in the full view/, 'done', 'add photos'],
  ['ui/Copyable.tsx', /if \(ok\) haptic\('done'\)/, 'done', 'copy'],
  ['screens/pane/HomeRows.tsx', /\{ id: 'later', feel: 'done' as const/, 'done', 'later (long-press menu)'],
  ['screens/pane/HomeRows.tsx', /\{ id: 'ignore', feel: 'done' as const/, 'done', 'ignore (long-press menu)'],
  ['screens/tasks/TasksScreen.tsx', /\{ id: 'pin', feel: 'done' as const/, 'done', 'pin (long-press menu)'],
  ['screens/tasks/TasksScreen.tsx', /\{ id: 'seen', feel: 'done' as const/, 'done', 'mark seen (long-press menu)'],
  ['screens/task/TaskDetailScreen.tsx', /act="stop"\s+say=\{tr\('task\.stop'\)\}\s+feel="done"/, 'done', 'stop'],
  ['screens/pane/InWindowCard.tsx', /if \(action !== 'open'\) haptic\('done'\)/, 'done', 'card waiting on the window: allow, later, stop (open is walking)'],
  ['screens/tasks/SwipeRow.tsx', /if \(over && !past\.current && !open\.current\) \(haptic\('done'\)/, 'done', 'swiping left to the point where it can be released'],
  ['voice/dictate.tsx', /haptic\('done'\); \/\/ Finished speaking/, 'done', 'finished speaking (the start is the same)'],
  // decided something inside long round buttons (a small thing): done
  ['screens/me/AccountScreen.tsx', /label=\{tr\('pairing\.signOutConfirm'\)\}\s+danger\s+feel="done"/, 'done', 'sign out'],
  ['screens/me/AccountScreen.tsx', /label=\{tr\('pairing\.logoutForget'\)\}\s+danger\s+feel="done"/, 'done', 'sign out and remove this phone from the account'],
  ['screens/pairing/PairingSheets.tsx', /label=\{tr\('notice\.remove'\)\}\s+danger\s+feel="done"/, 'done', 'remove the newly signed-in phone'],
  ['screens/me/AboutScreen.tsx', /<PillButton label=\{tr\('about\.errorsClear'\)\}[^\n]*feel="done"/, 'done', 'clear the error log'],
  ['screens/pairing/DeviceScreen.tsx', /confirm: tr\('computers\.remove'\), cancel: tr\('computers\.keep'\), feel: 'done'/, 'done', 'confirm removing a computer or phone'],
  ['screens/me/SubScreens.tsx', /confirm: tr\('auto\.revoke'\), feel: 'done'/, 'done', 'confirm revoking an auto-approve rule'],
  ['screens/me/DeleteAccountScreen.tsx', /confirm: tr\('me\.deleteAccount'\), cancel: tr\('account\.keep'\), feel: 'done'/, 'done', 'confirm deleting the account'],
  // did not work: fail; merely refused: warn
  ['screens/task/TaskDetailScreen.tsx', /if \(bad\) \(setShakeAt\(Date\.now\(\)\), haptic\('fail'\)\)/, 'fail', 'a message was not sent, a task could not start, stopping did not work'],
  ['screens/pane/useAnswering.ts', /if \(state\.kind === 'failed' \|\| state\.kind === 'expired'\) haptic\('fail'\)/, 'fail', 'the computer later said an answer did not get done'],
  ['voice/dictate.tsx', /if \(!said\) return \(haptic\('fail'\)/, 'fail', 'voice was not understood'],
  ['screens/task/PhotoPicker.tsx', /haptic\('warn'\);\s*setNote\(tr\('photos\.max'/, 'warn', 'more than 9 photos'],
  ['screens/task/AttachSheet.tsx', /if \(!v\.ok\) return \(haptic\('warn'\)/, 'warn', 'file over 100 MB, video too long'],
];

test('FL-4 every interaction on the list falls under its kind: walking ones do not vibrate, the others match the table', () => {
  for (const [file, where, feel, what] of TABLE) {
    const text = files.find((f) => f.rel === file)?.text;
    assert.ok(text, `${file} is gone (${what})`);
    const m = where.exec(text);
    assert.ok(m, `${what}: not found in ${file}, perhaps the wording changed or the haptic is missing`);
    if (feel === null) assert.doesNotMatch(m[0], /haptic|feel=/, `${what} is walking, it must not vibrate`);
    else assert.ok(m[0].includes(`'${feel}'`) || m[0].includes(`"${feel}"`), `${what} should be ${feel}`);
  }
});

test('FL-5 things the background does by itself do not vibrate; things done by swiping left do not vibrate a second time', () => {
  const answering = read('../screens/pane/useAnswering.ts');
  assert.doesNotMatch(answering, /state\.kind === 'sent'[\s\S]{0,80}haptic/, 'the window accepted it, answered elsewhere: no vibration');
  assert.doesNotMatch(read('../screens/today/TodayScreen.tsx'), /haptic\('[a-z]+'\);\s*animateNextLayout\(\);\s*setFresh/, '"Think again" finished thinking: no vibration');
  const swipe = read('../screens/tasks/SwipeRow.tsx');
  assert.match(swipe, /const did = \(\) => \{\s*if \(!buzzed\.current\) haptic\('done'\);/, 'the swipe reached its point and vibrated; tapping the revealed button does not vibrate again');
  // pinning is done from swiping left or from the long-press menu: the vibration is at those two places, the action itself no longer vibrates
  assert.doesNotMatch(read('../screens/tasks/TasksScreen.tsx'), /pin: \(id: string, on: boolean\) => \{\s*haptic/);
});
