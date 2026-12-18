// A task entrusted by someone else, after tapping "Accept": a full page, with look and usage following the new task page (after accepting, an interaction similar to creating a task appears, keeping the experience as consistent as possible).
// Top bar: close on the left, title in the middle; a logo in the empty middle, grey text below "Which project to do it in", and a clear glass capsule "netbee ⌄" that opens a system menu when tapped
// (the one written in the brief comes first, labelled "Written in the brief", followed by the projects on my computer, and at the bottom "Let the clone look and decide"), with a grey line under the capsule explaining why this was chosen.
// Below: a small glass capsule for the mode (official names Auto / Accept edits / Manual, as recorded for this person), then the same input box as the new task page: write to add a line for the clone if wanted (optional),
// and the round button starts work: a green check appears the moment it is tapped, and once opened it returns to the task page. The added line waits until the computer has opened the task window and is then sent into that window.
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Image, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTheme } from '../../theme/ThemeProvider';
import { modalTop } from '../../ui/page';
import { BAR_H, TopBar } from '../../ui/TopBar';
import { useModalKbPad } from '../../ui/modalKeyboard.ts';
import { useWriteVoice, WriteField } from '../../ui/WriteField';
import { haptic } from '../../ui/native';
import { askBook, peerName, useAsks } from '../../people/ask/app.ts';
import { people, usePeople } from '../../people/store.ts';
import type { TakeMode } from '../../people/contactMeta.ts';
import { sync, useSyncPick } from '../../sync/store.ts';
import { Toast, useToast } from '../../voice/ui';
import { projectsOf } from './incomingPc.ts';
import { FIND_SELF, ModePill, WherePill } from './incomingParts';
import { startNotes, takerTask } from './nav.ts';

const str = (x: unknown): string | null => (typeof x === 'string' && x.trim() ? x.trim() : null);

export function AskStartScreen({ navigation, route }: { navigation: any; route: any }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const insets = useSafeAreaInsets();
  const { rootRef, kbPad } = useModalKbPad();
  const top = modalTop(insets.top, true);
  const id: string = route?.params?.id;
  useAsks();
  const r = askBook()?.asks.get(id);
  const sv = useSyncPick((s) => ({ ledger: s.ledger }));
  const projects = useMemo(() => projectsOf(sv), [sv]);
  const peer = r?.peer ?? '';
  const name = peer ? peerName(peer) : '';
  const kept = usePeople((s) => s.data.contacts.find((x) => x.account_id === peer)?.takeMode);
  const hint = r ? str(r.f.fields.project_hint) : null;
  const known = r ? (r.self.project ?? str(r.f.accept?.project)) : null;
  const guess = known ?? (hint && projects.includes(hint) ? hint : null);
  const [picked, setPicked] = useState<string | null | undefined>(undefined);
  const where = picked === undefined ? guess : picked;
  const [mode, setMode] = useState<TakeMode | null>(null);
  const how: TakeMode = mode ?? kept ?? 'auto';
  const [text, setText] = useState('');
  const textNow = useRef(text);
  textNow.current = text;
  const [toast, showToast] = useToast();
  const voice = useWriteVoice({ setText: (f) => setText(f(textNow.current)), onNote: (k) => showToast(tr(k)) });
  const [done, setDone] = useState(false);
  // Tapped to start: once the computer has opened the task, go to that task conversation page, same as creating a task; if not opened within half a minute, go back to the task page
  const task = r ? takerTask(r) : null;
  useEffect(() => {
    if (!done || !task) return;
    // The added line: sent straight in once the task is opened
    const note = startNotes[id];
    if (note) (delete startNotes[id], sync.say(task, note));
    navigation.replace('TaskDetail', { id: task });
  }, [done, task, navigation, id]);
  useEffect(() => {
    if (!done) return;
    const k = setTimeout(() => navigation.isFocused?.() !== false && navigation.goBack(), 30_000);
    return () => clearTimeout(k);
  }, [done, navigation]);

  const go = async () => {
    if (done || !r) return;
    // A green check at once on tap (same as the new task page); the approval record and the acceptance are sent afterwards
    setDone(true);
    haptic('done');
    const said = text.trim();
    if (said) startNotes[id] = said;
    if (how !== kept) await people.setTakeMode(peer, how);
    await askBook()?.accept(id, where ?? undefined);
  };

  return (
    <View ref={rootRef} style={{ flex: 1, backgroundColor: t.grouped, paddingBottom: kbPad }}>
      <ScrollView keyboardShouldPersistTaps="handled" contentInsetAdjustmentBehavior="never" style={{ flex: 1 }} contentContainerStyle={[st.mid, { paddingTop: top + BAR_H }]}>
        {kbPad > 0 ? null : <Image source={require('../../assets/app-icon.png')} style={[st.logo, { borderColor: t.separator }]} accessibilityIgnoresInvertColors accessible={false} />}
        <WherePill where={where} guess={guess} hint={hint} projects={projects} onPick={(x) => setPicked(x === FIND_SELF ? null : x)} />
      </ScrollView>

      {/* Below: the same row of small capsules and the same input box as the new task page; the round button starts work */}
      <View style={[st.bottom, { paddingBottom: kbPad ? 8 : Math.max(12, insets.bottom - 8) }]}>
        <ModePill name={name} mode={how} onPick={setMode} />
        <WriteField
          maxLength={2000}
          text={text}
          onChangeText={setText}
          voice={voice}
          busy={done}
          placeholder={tr('ask.in.startSay')}
          label={tr('ask.in.startSay')}
          send={{ say: tr('ask.in.startGo'), status: done ? 'done' : undefined, disabled: !r, onPress: () => void go() }}
        />
      </View>

      <TopBar modal top={top} title={tr('ask.in.startPage')} onBack={() => navigation.goBack()} />
      {voice.sheets}
      <Toast text={toast} />
    </View>
  );
}

const st = StyleSheet.create({
  mid: { flexGrow: 1, alignItems: 'center', justifyContent: 'center', gap: 18, paddingHorizontal: 16, paddingBottom: 12 },
  logo: { width: 64, height: 64, borderRadius: 14.4, borderWidth: StyleSheet.hairlineWidth },
  bottom: { flexShrink: 0, paddingHorizontal: 12, paddingTop: 4, gap: 8 },
});
