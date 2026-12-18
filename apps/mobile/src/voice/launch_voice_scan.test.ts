// The commitments the privacy policy makes about sending voice.
// The guarding code is in .tsx (voice/ui.tsx, voice/dictate.tsx, NewTaskScreen.tsx, TaskDetailScreen.tsx), which node cannot load, so read the source to check; the UI half is in e2e/pages/voice.yaml.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';

const here = path.dirname(new URL(import.meta.url).pathname);
const SRC = path.resolve(here, '..');
const read = (f: string) => readFileSync(path.join(SRC, f), 'utf8').replace(/\/\/.*$|\/\*[\s\S]*?\*\//gm, '');
function fnBody(src: string, sig: string): string {
  const i = src.indexOf(sig);
  assert.ok(i >= 0, `cannot find ${sig}`);
  let d = 0;
  for (let j = src.indexOf('{', src.indexOf(')', i)); j < src.length; j++) {
    if (src[j] === '{') d++;
    else if (src[j] === '}' && --d === 0) return src.slice(i, j + 1);
  }
  throw new Error('parentheses do not match');
}

test('VS-1 VO12: without consent only the explanation screen shows and it returns directly, without asking for microphone permission; the system is asked only after consent', () => {
  const b = fnBody(read('voice/ui.tsx'), 'export async function voiceGate(');
  const iConsent = b.indexOf('if (!o.consented)');
  const iPerm = b.search(/voiceNative\.(permission|requestPermission)\(/);
  assert.ok(iConsent >= 0 && iPerm > iConsent, 'must check whether consent was given first');
  const consentBlock = b.slice(iConsent, b.indexOf('}', iConsent) + 1);
  assert.match(consentBlock, /showIntro\(\)/);
  assert.match(consentBlock, /return false/);
  assert.doesNotMatch(consentBlock, /requestPermission|permission\(/);
});

test('VS-2 privacy policy P-077: the explanation screen says which recognition service the speech goes to (the provider the server gives), and all six languages carry {{provider}}', () => {
  const ui = read('voice/ui.tsx');
  assert.match(fnBody(ui, 'export function IntroSheet('), /tr\('voice\.introBold', \{ provider \}\)/);
  for (const l of ['zh-CN', 'en', 'ja', 'ko', 'fr', 'es']) {
    const v = JSON.parse(readFileSync(path.join(SRC, `i18n/locales/${l}.json`), 'utf8')).voice.introBold;
    assert.match(v, /\{\{provider\}\}/, l);
  }
  // the new-task page, the entrust page and the contact conversation share useWriteVoice of WriteField
  for (const f of ['screens/task/TaskDetailScreen.tsx', 'ui/WriteField.tsx']) assert.match(read(f), /<IntroSheet[^>]*provider=\{voiceCfg\?\.provider/, f);
});

test('VS-3 privacy policy P-076: with no voice configured on the server (voice in server-config is null) the microphone button does not show', () => {
  {
    const s = read('screens/task/TaskDetailScreen.tsx');
    assert.match(s, /const voiceCfg = useVoiceConfig\(\)/);
    assert.match(s, /\{voiceCfg \? <ComposerIcon name="mic"/, 'the mic on the task page is not decided by voiceCfg');
    assert.equal((s.match(/dict\.start/g) ?? []).length, 2, 'only the mic and just after consenting start recording');
  }
  {
    // shared write box: on is whether voiceCfg exists, and the mic shows by on
    const s = read('ui/WriteField.tsx');
    assert.match(s, /const voiceCfg = useVoiceConfig\(\)/);
    assert.match(s, /on: !!voiceCfg/);
    assert.match(s, /\{voice\.on \? <ComposerIcon name="mic"/, 'the mic in the shared write box is not decided by voiceCfg');
    assert.equal((s.match(/dict\.start/g) ?? []).length, 2, 'only the mic and just after consenting start recording');
  }
});

test('VS-4 privacy policy P-062: what is sent by typing does not go through the voice service (only the two recording paths call transcribe)', () => {
  const callers = ['voice/clips.ts', 'voice/dictate.tsx', 'screens/newtask/NewTaskScreen.tsx', 'screens/task/TaskDetailScreen.tsx', 'voice/store.ts'].filter((f) => /\btranscribe\(/.test(read(f)));
  assert.deepEqual(callers.sort(), ['voice/clips.ts', 'voice/dictate.tsx']);
  assert.ok(read('voice/dictate.tsx').indexOf('transcribe(') > read('voice/dictate.tsx').indexOf('const run = '), 'called only at the step after recording finishes');
});

test('VS-5 recordings in both places are deleted as soon as they are transcribed, and ones not transcribed are also deleted on tapping the cross or leaving; the text only goes into the input box and is not sent automatically', () => {
  const d = read('voice/dictate.tsx');
  const run = fnBody(d, 'const run = useCallback(async (path: string, ms: number) =>');
  const iSaid = run.indexOf('await transcribe(');
  const iRm = run.indexOf('void removeFile(path)');
  assert.ok(iSaid >= 0 && iRm > iSaid && iRm < run.indexOf('cb.current.onText(said)'), 'delete the recording first, then hand over the text');
  assert.match(fnBody(d, 'const cancel = useCallback(async () =>'), /removeFile\(L\.path\)[\s\S]*voiceNative\.cancel\(\)/);
  assert.match(d, /if \(cb\.current\.keep\) void done\(\);\s*else void cancel\(\);/, 'leaving this page');
  for (const f of ['screens/task/TaskDetailScreen.tsx', 'ui/WriteField.tsx']) {
    const s = read(f);
    const at = s.indexOf('onText: (said) =>');
    const on = s.slice(at, s.indexOf('onNote:', at));
    assert.match(on, /joinSaid\(/);
    assert.doesNotMatch(on, /doSay|doSend|sync\./, `${f} must not auto-send after speaking`);
  }
});

test('VS-6 privacy policy P-072, /delete-account line 68: sign-out or clean-up deletes all recordings (manifest + the whole recording directory + whether consent was given)', () => {
  const b = fnBody(read('voice/store.ts'), 'export async function clearVoice(');
  assert.match(b, /clips\.clearAll\(\)/);
  assert.match(b, /RNFS\.readDir\(dir\)[\s\S]*RNFS\.unlink/);
  assert.match(b, /if \(opts\.prefs\) await voicePrefs\.clear\(\)/);
});
