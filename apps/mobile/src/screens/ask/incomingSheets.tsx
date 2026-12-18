// Sheets that pop up on the taking side: decline / stop (whether to say something -> say it), tell them it cannot be done, people without a computer ticking how many items are done,
// open one item to see where and how it was checked (incoming spec section 4 and the end of 6; deliver spec section 3). "Needs changes", changing the drafted message, and answering the other clone's question are full pages (EditSayScreen, AskAnswerScreen).
import React, { useEffect, useRef, useState } from 'react';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { useRaised, useTheme } from '../../theme/ThemeProvider';
import { Sheet } from '../../ui/Sheet';
import { PillButton, Spinner } from '../../ui/kit';
import type { ItemView } from './incomingView.ts';
import { noOrphan } from '../../ui/fmt.ts';
import { Tick } from './incomingParts';
import { Meant } from './Meant';

const K = (k: string) => `ask.in.${k}`;

/** An editable input: always there and always writable (when the computer is asleep the clone cannot draft, and this must not block); while the clone drafts, a spinner sits beside it, and once drafted it fills in, and once I have edited it is not overwritten */
function Box({ value, onChange, hint, busy, big }: { value: string; onChange: (s: string) => void; hint: string; busy?: boolean; big?: boolean }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  return (
    <View style={{ gap: 6 }}>
      {busy && !value ? (
        <View accessibilityLiveRegion="polite" style={{ flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 4 }}>
          <Spinner small />
          <Text style={{ color: t.textSub, fontSize: 15, lineHeight: 20 }}>{tr(K('drafting'))}</Text>
        </View>
      ) : null}
      <View style={[st.box, { backgroundColor: t.card, minHeight: big ? 140 : 100 }]}>
        <TextInput value={value} onChangeText={onChange} multiline autoFocus={!busy} placeholder={hint} placeholderTextColor={t.textSub} accessibilityLabel={hint} style={[st.input, { color: t.text }]} />
      </View>
    </View>
  );
}

function useDrafted(drafted: string | null | undefined, open: boolean): [string, (s: string) => void] {
  const [text, setText] = useState('');
  const touched = useRef(false);
  useEffect(() => {
    if (!open) {
      touched.current = false;
      setText('');
    }
  }, [open]);
  useEffect(() => {
    if (open && drafted && !touched.current) setText(drafted);
  }, [drafted, open]);
  return [text, (s) => ((touched.current = true), setText(s))];
}

/** Decline / stop because it cannot be done: first ask whether to say something; if so the clone drafts a message first, I look it over, can edit it, and then it is sent */
export function EndSheet({ kind, visible, name, drafted, meaning, busy, onDraft, onQuiet, onSend, onClose }: {
  kind: 'decline' | 'giveup';
  visible: boolean;
  name: string;
  /** The message the clone drafted; null while still drafting; always null with no computer, busy=false, I write it myself */
  drafted: string | null;
  /** What that message means in my language: only present when the other side reads another language (G4); not shown once I have edited the text */
  meaning?: string;
  busy: boolean;
  onDraft: () => void;
  onQuiet: () => void;
  onSend: (text: string) => void;
  onClose: () => void;
}) {
  const { t: tr } = useTranslation();
  const t = useRaised(); // Drawer background: in dark mode a white card; the input is one step brighter than the drawer, otherwise the edge is not visible
  const [say, setSay] = useState(false);
  useEffect(() => {
    if (!visible) setSay(false);
  }, [visible]);
  const [text, setText] = useDrafted(drafted, visible && say);
  const d = kind === 'decline';
  if (!say)
    return (
      <Sheet visible={visible} onDismiss={onClose} title={tr(K(d ? 'declineAsk' : 'giveupAsk'), { name })} body={tr(K(d ? 'declineAskBody' : 'giveupBody'), { name })}>
        <View style={{ gap: 10 }}>
          <PillButton label={tr(K('sayOne'))} kind="primary" onPress={() => (setSay(true), onDraft())} style={st.btn} />
          <PillButton label={tr(K(d ? 'declineQuiet' : 'giveupQuiet'))} danger onPress={onQuiet} style={st.btn} feel="done" />
          <PillButton label={tr(K('think'))} onPress={onClose} style={st.btn} />
        </View>
      </Sheet>
    );
  return (
    <Sheet visible={visible} onDismiss={onClose} onBack={() => setSay(false)} title={tr(K('sayTitle'), { name })}>
      <View style={{ gap: 10 }}>
        <Box value={text} onChange={setText} hint={tr(K('sayTitle'), { name })} busy={busy} />
        {meaning && text === drafted ? <Text style={[st.note, { color: t.textSub }]}>{noOrphan(tr('ask.meaning', { x: meaning }))}</Text> : null}
        <Text style={[st.note, { color: t.textSub }]}>{noOrphan(tr(K('sayNote')))}</Text>
        <PillButton label={tr(K(d ? 'sendDecline' : 'sendGiveup'))} kind="primary" disabled={!text.trim()} onPress={() => onSend(text.trim())} style={st.btn} feel="done" />
      </View>
    </Sheet>
  );
}

/** Tell them it cannot be done: the clone drafts a message, I look it over and tap "Send", and go into the chat */
export function TellSheet({ visible, name, drafted, meaning, busy, onSend, onClose }: { visible: boolean; name: string; drafted: string | null; meaning?: string; busy: boolean; onSend: (text: string) => void; onClose: () => void }) {
  const { t: tr } = useTranslation();
  const t = useRaised(); // Drawer background: in dark mode a white card; the input is one step brighter than the drawer, otherwise the edge is not visible
  const [text, setText] = useDrafted(drafted, visible);
  return (
    <Sheet visible={visible} onDismiss={onClose} title={tr(K('tellThem'), { name })}>
      <View style={{ gap: 10 }}>
        <Box value={text} onChange={setText} hint={tr(K('tellThem'), { name })} busy={busy} />
        {meaning && text === drafted ? <Text style={[st.note, { color: t.textSub }]}>{noOrphan(tr('ask.meaning', { x: meaning }))}</Text> : null}
        <Text style={[st.note, { color: t.textSub }]}>{noOrphan(tr(K('tellNote')))}</Text>
        <PillButton label={tr(K('sendOut'))} kind="primary" disabled={!text.trim()} onPress={() => onSend(text.trim())} style={st.btn} feel="done" />
      </View>
    </Sheet>
  );
}

/** A person without a computer delivers themselves: tick item by item whether it is done, so one tap does not count everything as done */
export function HandSheet({ web, visible, name, items, onSend, onClose }: { web?: boolean; visible: boolean; name: string; items: { item_id: string; text: string }[]; onSend: (done: Record<string, boolean>) => void; onClose: () => void }) {
  const t = useRaised(); // Drawer background: in dark mode a white card; the input is one step brighter than the drawer, otherwise the edge is not visible
  const { t: tr } = useTranslation();
  const [done, setDone] = useState<Record<string, boolean>>({});
  useEffect(() => {
    if (!visible) setDone({});
  }, [visible]);
  return (
    <Sheet visible={visible} onDismiss={onClose} title={tr(K('handTitle'))} body={tr(K(web ? 'webHandBody' : 'handBody'), { name })}>
      <View style={{ gap: 10 }}>
        {items.map((it) => {
          const on = !!done[it.item_id];
          return (
            <Pressable key={it.item_id} onPress={() => setDone({ ...done, [it.item_id]: !on })} accessibilityRole="checkbox" accessibilityState={{ checked: on }} accessibilityLabel={it.text} style={[st.option, { backgroundColor: on ? t.optionSoft : t.card }]}>
              <Tick on={on} many />
              <Text style={[st.body, { color: t.text, flex: 1 }]}>{it.text}</Text>
            </Pressable>
          );
        })}
        <PillButton label={tr(K(web ? 'webDeliver' : 'deliverTo'), { name })} kind="primary" onPress={() => onSend(done)} style={st.btn} feel="done" />
      </View>
    </Sheet>
  );
}

/** Tap one item in the list: where and how it was checked */
export function ItemSheet({ item, onClose }: { item: ItemView | null; onClose: () => void }) {
  const t = useRaised(); // Drawer background: in dark mode a white card; the input is one step brighter than the drawer, otherwise the edge is not visible
  const { t: tr } = useTranslation();
  return (
    <Sheet visible={!!item} onDismiss={onClose} title={item?.text}>
      <View style={[st.card, { backgroundColor: t.card }]}>
        {item?.detail?.where ? (
          <View style={{ gap: 2 }}>
            <Text style={[st.note, { color: t.textSub }]}>{tr(K('where'))}</Text>
            <Meant sel x={item.detail.where} style={[st.body, { color: t.text }]} />
          </View>
        ) : null}
        <View style={{ gap: 2 }}>
          <Text style={[st.note, { color: t.textSub }]}>{tr(K('how'))}</Text>
          <Meant sel x={item?.detail?.how ?? ''} style={[st.body, { color: t.text }]} />
        </View>
      </View>
    </Sheet>
  );
}

const st = StyleSheet.create({
  btn: { minHeight: 48 },
  box: { borderRadius: 18, borderCurve: 'continuous', paddingHorizontal: 8, paddingVertical: 4 },
  input: { flex: 1, minHeight: 92, maxHeight: 240, paddingHorizontal: 10, paddingTop: 10, paddingBottom: 10, fontSize: 17, lineHeight: 23, textAlignVertical: 'top' },
  note: { fontSize: 14, lineHeight: 19 },
  label: { fontSize: 17, lineHeight: 23, fontWeight: '600' },
  body: { fontSize: 17, lineHeight: 23 },
  card: { borderRadius: 18, borderCurve: 'continuous', padding: 14, gap: 10 },
  option: { flexDirection: 'row', alignItems: 'center', gap: 12, borderRadius: 16, borderCurve: 'continuous', paddingHorizontal: 14, paddingVertical: 10, minHeight: 52 },
});
