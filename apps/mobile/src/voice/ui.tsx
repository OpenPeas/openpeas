// UI parts for sending voice: small cards (too short, nothing heard), the first-use explanation, no microphone permission,
// and the playback in the bubbles sent by the old "hold to talk" (recordings are kept 30 days; no new ones are stored any more). Recording and transcription are in dictate.tsx.
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AccessibilityInfo, Linking, Pressable, StyleSheet, Text, View, type ViewStyle } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTranslation } from 'react-i18next';
import { useRaised, useTheme } from '../theme/ThemeProvider';
import type { Palette } from '../theme/tokens';
import { PillButton } from '../ui/kit';
import { Glass, Sym } from '../ui/native';
import { Sheet } from '../ui/Sheet';
import { BAR_H } from '../ui/TopBar';
import { fmtDur, staticBars, TOAST_MS, type Clip } from './model';
import { voiceNative } from './native';

const isDark = (t: Palette) => t.bg === '#000000';

// ---------- Small cards ----------
export function useToast(): [string | null, (s: string) => void] {
  const [msg, setMsg] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const show = useCallback((s: string) => {
    setMsg(s);
    AccessibilityInfo.announceForAccessibility(s);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setMsg(null), TOAST_MS);
  }, []);
  useEffect(() => () => void (timer.current && clearTimeout(timer.current)), []);
  return [msg, show];
}
/** A one-line light notice: a glass pill below the top bar that disappears after a few seconds (like the system apps) */
export function Toast({ text, top }: { text: string | null; /** The top bar is not its usual height (conversation page, a page pushed up from the bottom): where to start placing from */ top?: number }) {
  const t = useTheme();
  const insets = useSafeAreaInsets();
  if (!text) return null;
  return (
    <View pointerEvents="none" style={[st.toastWrap, { top: top ?? insets.top + BAR_H + 8 }]}>
      <View style={st.toast}>
        <Glass corner={24} />
        <Text style={{ color: t.text, fontSize: 16, lineHeight: 22, fontWeight: '600', textAlign: 'center' }}>{text}</Text>
      </View>
    </View>
  );
}

// ---------- Playback row ----------
let playingId: string | null = null;
const playListeners = new Set<() => void>();
function setPlaying(id: string | null) {
  playingId = id;
  playListeners.forEach((f) => f());
}

export function PlayRow({ clip, style }: { clip: Pick<Clip, 'id' | 'path' | 'durationMs'>; style?: ViewStyle }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const dark = isDark(t);
  const [playing, setP] = useState(playingId === clip.id);
  const [pos, setPos] = useState(0);
  useEffect(() => {
    const f = () => setP(playingId === clip.id);
    playListeners.add(f);
    return () => void playListeners.delete(f);
  }, [clip.id]);
  useEffect(() => {
    if (!playing) return;
    const timer = setInterval(async () => {
      const s = await voiceNative.playStatus();
      if (s.path !== clip.path) return setPlaying(null);
      setPos(s.durMs > 0 ? s.posMs / s.durMs : 0);
      if (!s.playing) {
        setPlaying(null);
        setPos(0);
      }
    }, 120);
    return () => clearInterval(timer);
  }, [playing, clip.path]);
  const toggle = async () => {
    if (playing) {
      await voiceNative.pause();
      setPlaying(null);
    } else {
      try {
        await voiceNative.play(clip.path);
        setPlaying(clip.id);
      } catch {
        setPlaying(null);
      }
    }
  };
  const bars = staticBars(clip.id);
  const base = dark ? '#8E8E93' : '#E2A86E';
  const done = dark ? '#FF9F45' : '#B4530C';
  return (
    <View style={[{ flexDirection: 'row', alignItems: 'center', gap: 10 }, style]}>
      <Pressable accessibilityRole="button" accessibilityLabel={tr(playing ? 'voice.pause' : 'voice.play')} hitSlop={7} onPress={toggle} style={st.playBtn}>
        <Sym name={playing ? 'pause.fill' : 'play.fill'} else={playing ? 'closeSmall' : 'chevronRight'} size={12} color="#1D1C1A" />
      </Pressable>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 3, height: 22 }} accessible={false}>
        {bars.map((h, i) => (
          <View key={i} style={{ width: 4, height: Math.min(22, h), borderRadius: 2, backgroundColor: playing && i / bars.length < pos ? done : base }} />
        ))}
      </View>
      <Text style={{ fontSize: 14, color: dark ? t.textSub : '#8A5A2E', marginLeft: 'auto' }}>{fmtDur(clip.durationMs)}</Text>
    </View>
  );
}

// ---------- First use, no microphone permission ----------
export function IntroSheet({ visible, provider, onOk, onLater }: { visible: boolean; provider: string; onOk: () => void; onLater: () => void }) {
  const t = useTheme();
  const raised = useRaised();
  const { t: tr } = useTranslation();
  return (
    <Sheet visible={visible} onDismiss={onLater} title={tr('voice.introTitle')} body={tr('voice.introSub')}>
      <View style={[st.box, { backgroundColor: raised.card }]}>
        <Text style={{ color: t.text, fontSize: 16, lineHeight: 23 }}>
          <Text style={{ fontWeight: '700' }}>{tr('voice.introBold', { provider })}</Text>
          {tr('voice.introRest')}
        </Text>
        <Text style={{ color: t.textSub, fontSize: 15, lineHeight: 21 }}>{tr('voice.introNote')}</Text>
      </View>
      <Text style={{ color: t.textSub, fontSize: 15, lineHeight: 20, paddingHorizontal: 8 }}>{tr('voice.introPerm')}</Text>
      <PillButton kind="primary" label={tr('voice.introOk')} onPress={onOk} />
      <PillButton label={tr('voice.introLater')} onPress={onLater} />
    </Sheet>
  );
}

export function PermSheet({ visible, onClose }: { visible: boolean; onClose: () => void }) {
  const { t: tr } = useTranslation();
  return (
    <Sheet visible={visible} onDismiss={onClose} title={tr('voice.permTitle')} body={tr('voice.permBody')}>
      <PillButton
        kind="primary"
        label={tr('voice.permGo')}
        onPress={() => {
          onClose();
          // Jump to the CouchShip page in system settings
          void Linking.openSettings();
        }}
      />
      <PillButton label={tr('voice.cancel')} onPress={onClose} />
    </Sheet>
  );
}

/**
 * Whether recording can start: no consent yet -> show the explanation; permission denied before -> show the no-permission page; never asked -> show the system prompt; granted -> can record.
 * Tapping the mic goes through this first.
 */
export async function voiceGate(o: { consented: boolean; showIntro: () => void; showPerm: () => void }): Promise<boolean> {
  if (!o.consented) {
    o.showIntro();
    return false;
  }
  const p = await voiceNative.permission();
  if (p === 'granted') return true;
  if (p === 'denied') {
    o.showPerm();
    return false;
  }
  const r = await voiceNative.requestPermission();
  if (r !== 'granted') o.showPerm();
  return r === 'granted'; // tap once and it records; permission just granted, so keep recording
}

const st = StyleSheet.create({
  toastWrap: { position: 'absolute', left: 24, right: 24, alignItems: 'center', zIndex: 20 },
  toast: { borderRadius: 24, borderCurve: 'continuous', paddingVertical: 12, paddingHorizontal: 20 },
  box: { borderRadius: 20, borderCurve: 'continuous', padding: 16, gap: 10 },
  playBtn: { width: 30, height: 30, borderRadius: 15, backgroundColor: '#F28A24', alignItems: 'center', justifyContent: 'center' },
});
