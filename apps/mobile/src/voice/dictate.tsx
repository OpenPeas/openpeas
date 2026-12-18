// Write by speaking (replaces hold to talk, release to send, the full-screen dark layer, and swipe up to see the text):
// tap the mic once to record, and the recording shows in the write box; tap the check when done, the whole thing is transcribed and put into the input box, and you review, edit, and send it yourself. Tap the cross to discard.
// A recording is deleted as soon as it is transcribed; one that was not transcribed is kept and can be transcribed again, and tapping the cross or leaving deletes it. Shared by the conversation page and the new task page.
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AppState, Platform, StyleSheet, Text, View } from 'react-native';
import * as RNFS from '@dr.pogodin/react-native-fs';
import { useTranslation } from 'react-i18next';
import { useTheme } from '../theme/ThemeProvider';
import { ComposerIcon, RoundAct } from '../ui/composer';
import { Busy } from '../ui/buttons';
import { haptic } from '../ui/native';
import { errorReason, fmtDur, MAX_MS, MIN_MS, secondsLeft, type ErrorReason } from './model';
import { voiceNative } from './native';
import { newClipPath } from './store';
import { transcribe } from './transcribe';

const TICK_MS = 80;
const KEEP_LEVELS = 80;
const removeFile = (p: string) => RNFS.unlink(p).catch(() => {});

type Phase = { kind: 'idle' } | { kind: 'recording'; ms: number } | { kind: 'transcribing'; path: string; ms: number } | { kind: 'failed'; path: string; ms: number; error: ErrorReason };
export type Dictation = { phase: Phase; levels: number[]; start: () => void; done: () => void; cancel: () => void; retry: () => void };

/**
 * Record a segment and transcribe it to text. onText receives the text (the page puts it into the input box); onNote shows a small notice (too short, nothing heard).
 * keep: when leaving this page, what is being recorded or transcribed is still transcribed and put in (conversation page, the text stays in that task's draft); if not given it is dropped (new task).
 */
export function useDictation(o: { gate: () => Promise<boolean>; onText: (said: string) => void; onNote: (key: 'voice.tooShort' | 'voice.notHeard') => void; keep?: boolean }): Dictation {
  const [phase, setPhase] = useState<Phase>({ kind: 'idle' });
  const [levels, setLevels] = useState<number[]>([]);
  const cb = useRef(o);
  cb.current = o;
  const failedPath = useRef('');
  failedPath.current = phase.kind === 'failed' ? phase.path : '';
  // Which segment: after a cancel or switching to another segment, a late result from the previous segment is ignored
  const live = useRef({ turn: 0, on: false, ready: false, stopping: false, ms: 0, path: '', gone: false });
  const poll = useRef<ReturnType<typeof setInterval> | null>(null);
  const stopPoll = () => {
    if (poll.current) clearInterval(poll.current);
    poll.current = null;
  };

  const run = useCallback(async (path: string, ms: number) => {
    const L = live.current;
    const turn = ++L.turn;
    L.path = path;
    setPhase({ kind: 'transcribing', path, ms });
    try {
      const said = (await transcribe(path, ms)).trim();
      if (L.turn !== turn) return;
      L.path = '';
      void removeFile(path);
      setPhase({ kind: 'idle' });
      // Not heard clearly: the error kind; when heard clearly the text appears by itself, with no further haptic (start and release each gave one)
      if (!said) return (haptic('fail'), cb.current.onNote('voice.notHeard'));
      cb.current.onText(said);
    } catch (e: any) {
      if (L.turn !== turn) return;
      if (L.gone) return void removeFile(path);
      haptic('fail');
      setPhase({ kind: 'failed', path, ms, error: errorReason(e ?? {}) });
    }
  }, []);

  const done = useCallback(async () => {
    const L = live.current;
    if (!L.on || !L.ready || L.stopping) return;
    L.stopping = true;
    stopPoll();
    haptic('done'); // Finished speaking (tap check / release): a crisp tap, same as at the start
    try {
      const r = await voiceNative.stop();
      if (r.ms < MIN_MS) {
        void removeFile(r.path);
        setPhase({ kind: 'idle' });
        cb.current.onNote('voice.tooShort');
      } else void run(r.path, r.ms);
    } catch {
      await voiceNative.cancel().catch(() => {});
      setPhase({ kind: 'idle' });
    } finally {
      L.on = L.ready = L.stopping = false;
    }
  }, [run]);

  const cancel = useCallback(async () => {
    const L = live.current;
    L.turn++;
    stopPoll();
    if (L.path) void removeFile(L.path);
    L.path = '';
    setPhase({ kind: 'idle' });
    if (L.on) {
      L.on = L.ready = false;
      await voiceNative.cancel().catch(() => {});
    }
  }, []);

  const start = useCallback(async () => {
    const L = live.current;
    if (L.on || L.path) return;
    L.on = true;
    L.ready = L.stopping = false;
    const turn = ++L.turn;
    if (!(await cb.current.gate().catch(() => false)) || L.turn !== turn) return void (L.on = false);
    haptic('done');
    setLevels([]);
    setPhase({ kind: 'recording', ms: 0 });
    try {
      await voiceNative.start(await newClipPath());
    } catch {
      L.on = false;
      setPhase({ kind: 'idle' });
      return;
    }
    // Tapped the cross right as recording was about to start, or left this page
    if (L.turn !== turn || L.gone) {
      L.on = false;
      await voiceNative.cancel().catch(() => {});
      return;
    }
    L.ready = true;
    poll.current = setInterval(async () => {
      const lv = await voiceNative.level().catch(() => null);
      if (!lv || !live.current.ready || L.turn !== turn) return;
      // A phone call came in, or the recording filled up: what was said is not lost, handle it as a tap on the check
      if (lv.state === 'interrupted' || lv.ms >= MAX_MS) return void done();
      setLevels((x) => [...x.slice(1 - KEEP_LEVELS), lv.level]);
      setPhase((p) => (p.kind === 'recording' ? { kind: 'recording', ms: lv.ms } : p));
    }, TICK_MS);
  }, [done]);

  useEffect(() => {
    const L = live.current;
    const sub = AppState.addEventListener('change', (s) => {
      if (s === 'background') void done();
    });
    return () => {
      sub.remove();
      L.gone = true;
      if (cb.current.keep) void done();
      else void cancel();
      stopPoll();
      // One that was not transcribed stays on this page, and is deleted when the person leaves
      if (cb.current.keep && failedPath.current) void removeFile(failedPath.current);
    };
  }, [done, cancel]);

  const retry = useCallback(() => {
    if (phase.kind === 'failed') void run(phase.path, phase.ms);
  }, [phase, run]);
  return { phase, levels, start: () => void start(), done: () => void done(), cancel: () => void cancel(), retry };
}

/** The two rows in the write box while recording: above, a waveform that follows the sound and the time; below, the cross at the left, a line of description in the middle, the check at the right. Same height as when typing, so the box does not jump. */
export function DictationBar({ d, inset }: { d: Dictation; /** The outer box leaves its own margin (new task) */ inset?: boolean }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const p = d.phase;
  if (p.kind === 'idle') return null;
  const left = p.kind === 'recording' ? secondsLeft(p.ms) : null;
  const fail = p.kind === 'failed' ? tr('voice.failedLine', { reason: tr(`voice.reason.${p.error.key}`, p.error.n !== undefined ? { n: p.error.n } : undefined) }) : '';
  const hint = p.kind === 'recording' ? (left !== null ? tr('voice.left', { n: left }) : tr('voice.doneHint')) : p.kind === 'failed' ? tr('voice.kept') : '';
  return (
    <View>
      <View style={[styles.top, { paddingHorizontal: inset ? 8 : 18 }]}>
        {p.kind === 'failed' ? (
          <Text accessibilityLiveRegion="polite" style={{ flex: 1, color: t.redText, fontSize: 16, lineHeight: 22 }}>{fail}</Text>
        ) : (
          <>
            <Wave levels={d.levels} on={p.kind === 'recording'} />
            <Text style={[styles.time, { color: p.kind === 'recording' ? t.text : t.textSub }]}>{fmtDur(p.ms)}</Text>
          </>
        )}
      </View>
      <View style={[styles.foot, inset ? null : { paddingHorizontal: 8, paddingBottom: 8 }]}>
        <ComposerIcon name="xmark" else="closeSmall" say={tr('voice.cancel')} onPress={d.cancel} />
        <View style={styles.mid} accessibilityLiveRegion="polite">
          {p.kind === 'transcribing' ? <Busy color={t.textSub} scale={0.7} /> : null}
          <Text style={{ flexShrink: 1, textAlign: 'center', color: left !== null ? t.accentText : t.textSub, fontSize: 14, lineHeight: 18 }}>{p.kind === 'transcribing' ? tr('voice.transcribing') : hint}</Text>
        </View>
        {p.kind === 'failed' ? <RoundAct act="retry" say={tr('voice.retry')} feel="done" onPress={d.retry} /> : <RoundAct act="ok" say={tr('voice.done')} disabled={p.kind === 'transcribing'} onPress={d.done} />}
      </View>
    </View>
  );
}

const BAR = 3, GAP = 3;
/** A full-width waveform: new sound comes in from the right and moves left, and where nothing is said it is a row of small dots */
function Wave({ levels, on }: { levels: number[]; on: boolean }) {
  const t = useTheme();
  const [w, setW] = useState(0);
  const n = Math.floor(w / (BAR + GAP));
  const tail = levels.slice(-n);
  const pad = Math.max(0, n - tail.length);
  return (
    <View accessible={false} importantForAccessibility="no" style={styles.wave} onLayout={(e) => setW(e.nativeEvent.layout.width)}>
      {Array.from({ length: n }, (_, i) => {
        const v = i < pad ? 0 : Math.max(0, Math.min(1, tail[i - pad]));
        return <View key={i} style={{ width: BAR, borderRadius: BAR / 2, height: BAR + Math.round(Math.pow(v, 0.8) * 25), backgroundColor: i < pad || !on ? t.chevron : t.primary }} />;
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  top: { height: 46, flexDirection: 'row', alignItems: 'center', gap: 14 },
  wave: { flex: 1, height: 30, flexDirection: 'row', alignItems: 'center', gap: GAP, overflow: 'hidden' },
  time: { ...(Platform.OS === 'ios' ? { fontFamily: 'ui-rounded' } : null), fontSize: 17, fontWeight: '600', fontVariant: ['tabular-nums'] },
  foot: { flexDirection: 'row', alignItems: 'center', gap: 2 },
  mid: { flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6 },
});
