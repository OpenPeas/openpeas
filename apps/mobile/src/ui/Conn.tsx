// The process of connecting to the computer: for the few seconds just after opening or connecting, write which step we are on, not "not connected" or "offline";
// only say so after a while of failing, and say it retries automatically. How many steps and how long each gets is in sync/phase.ts.
import React, { useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import type { SyncView } from '../sync/store.ts';
import type { ComputerView } from '../sync/multi.ts';
import { useTheme } from '../theme/ThemeProvider';
import { font } from '../theme/tokens';
import { offlineLine } from './fmt.ts';
import { animateNextLayout, Spinner } from './kit';
import { Sym } from './native';
import { connStepKey, pageFace, relayOffKey, topNote } from './connFace.ts';
import { usePhoneNet } from './phoneNet.ts';

type Conn = Pick<SyncView, 'link' | 'connecting' | 'pcOnline' | 'lastSeenPc' | 'offlineLabel'> & { configured?: boolean; loaded: boolean; computers?: ComputerView[]; /** first 3 seconds of connecting: do not write the step */ hush?: boolean };

/** Which step: connecting to the computer -> waiting for the computer to respond -> connected, fetching the latest content. Returns null when already connected. */
export function connStep(s: { link: SyncView['link']; connecting: boolean; online: boolean; loaded: boolean; hush?: boolean }, tr: (k: string) => string): string | null {
  const k = connStepKey(s);
  return k ? tr(k) : null;
}

/** One line: a small ring plus which step we are on */
export function ConnLine({ text }: { text: string }) {
  const t = useTheme();
  return (
    <View style={styles.line} accessibilityLiveRegion="polite">
      <Spinner small color={t.accent} />
      <Text style={{ color: t.textSub, fontSize: font.sub, fontWeight: '600', flexShrink: 1 }}>{text}</Text>
    </View>
  );
}

/**
 * The line under each page's title (the logic is connFace.ts topNote): first 3 seconds shows nothing; after that, if still not connected, write which step;
 * when truly not connected or the computer is truly offline, one small grey line, tap to see the explanation. quiet: this page already says the step elsewhere (the line at the top of the home page, the sentence in the middle).
 */
export function ConnBanner({ s, body, quiet }: { s: Conn; body?: string; quiet?: boolean }) {
  const { t: tr } = useTranslation();
  const note = topNote(s, quiet);
  if (!note) return null;
  if (note.kind === 'step') return <ConnLine text={tr(note.step)} />;
  if (note.banner === 'relayOff') return <RelayOffNote />;
  // connected to the server but the computer has never spoken (just paired and the computer went to sleep)
  if (note.banner === 'noAnswer') return <ConnNote title={tr('pane.noAnswer')} body={tr('pane.noAnswerHint')} />;
  // this page has no explanation of its own ("Me"): use the home page's two sentences, so tapping always shows an explanation
  return <ConnNote title={offlineLine(s, tr)} body={body ?? tr('pane.offlineHint')} />;
}

/** The phone is not connected to the server: tapping says what was found: the phone has no network, or has network but is not connected */
function RelayOffNote() {
  const { t: tr } = useTranslation();
  return <ConnNote title={tr('pane.relayOff')} body={tr(relayOffKey(usePhoneNet()))} />;
}

/**
 * The prompt for not connected or offline (replaces the old card with two lines of explanation): one small grey line at the top, "Computer offline · since 09:43", taking no card;
 * tap that line to expand the explanation, tap again to collapse. It disappears by itself when the computer is back.
 */
export function ConnNote({ title, body }: { title: string; body?: string }) {
  const t = useTheme();
  const [open, setOpen] = useState(false);
  return (
    <Pressable
      accessibilityRole={body ? 'button' : 'text'}
      accessibilityState={body ? { expanded: open } : undefined}
      accessibilityLabel={open && body ? `${title}\n${body}` : title}
      accessibilityLiveRegion="polite"
      disabled={!body}
      hitSlop={{ top: 8, bottom: 8 }}
      onPress={() => (animateNextLayout(), setOpen(!open))}
      style={({ pressed }) => [styles.note, pressed ? { opacity: 0.55 } : null]}
    >
      <View style={styles.noteHead}>
        <View style={[styles.noteDot, { backgroundColor: t.gray }]} />
        <Text numberOfLines={1} style={{ color: t.textSub, fontSize: font.small, lineHeight: 20, flexShrink: 1 }}>{title}</Text>
        {body ? <Sym name={open ? 'chevron.up' : 'chevron.down'} else={open ? 'chevronUp' : 'chevronDownSmall'} size={10} color={t.textFaint} /> : null}
      </View>
      {open && body ? <Text style={{ color: t.textSub, fontSize: font.small, lineHeight: 20, paddingLeft: 16 }}>{body}</Text> : null}
    </Pressable>
  );
}

/**
 * The full page when there is no content yet (just paired, reinstalled, new phone; replaces the old grey placeholder card):
 * a small ring in the middle and one sentence on which step we are on, with a line of small text below saying what will be here once connected. When truly not connected or the computer is truly offline the banner shows at the top and only the small text stays in the middle.
 * Once content arrives the page switches to the real one. top: how much space to leave at the top (status bar).
 */
export function ConnWait({ s, hint, top = 0, body }: { s: Conn & { configured: boolean }; hint: string; top?: number; body?: string }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const f = pageFace({ ...s, hasContent: false });
  const step = f.face === 'wait' && f.step ? tr(f.step) : null;
  return (
    <View style={{ flex: 1, backgroundColor: t.grouped, paddingTop: top }}>
      {f.face === 'wait' && f.banner ? (
        <View style={styles.waitBanner}>
          <ConnBanner s={s} body={body} quiet />
        </View>
      ) : null}
      <View style={styles.wait} accessibilityLiveRegion="polite">
        {step ? (
          <View style={styles.waitStep}>
            <Spinner small color={t.accent} />
            <Text style={{ color: t.textSub, fontSize: font.sub, fontWeight: '600', flexShrink: 1 }}>{step}</Text>
          </View>
        ) : null}
        <Text style={{ color: t.textFaint, fontSize: font.small, lineHeight: 20, textAlign: 'center' }}>{hint}</Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  line: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 6, minHeight: 28 },
  waitBanner: { paddingHorizontal: 16, paddingTop: 2 },
  note: { paddingHorizontal: 6, gap: 2, minHeight: 28, justifyContent: 'center' },
  noteHead: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  noteDot: { width: 8, height: 8, borderRadius: 4 },
  // slightly above the middle (the bottom bar is below), leave a breath between the two lines
  wait: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 10, paddingHorizontal: 40, paddingBottom: 96 },
  waitStep: { flexDirection: 'row', alignItems: 'center', gap: 8 },
});
