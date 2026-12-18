// Task window: the entrusting side sees "{name} task window" and the taking-over side sees "the task window {name} sees"
// both sides see the same content (protocol-people 4.8 ask.log). View only: the person's own words are right-hand bubbles, the AI's on the left, steps merge into one row that opens on tap, and commands open again to show the output.
import React, { useEffect, useMemo, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { useTheme } from '../../theme/ThemeProvider';
import { Sym } from '../../ui/native';
import { Page } from '../../ui/page';
import { MONO } from '../../ui/kit';
import { peerName, useAsk } from '../../people/ask/app.ts';
import { isFinal } from '../../people/ask/fold.ts';
import { useAskLog } from '../../people/askLogApp.ts';
import { winView, type WinRow, type WinStep } from './askWindowView.ts';
import { styles as s } from './parts';

export function AskWindowScreen({ navigation, route }: { navigation: any; route: any }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const id: string = route.params?.id;
  const r = useAsk(id);
  const d = useAskLog(id, r?.peer);
  const [open, setOpen] = useState<Set<string>>(new Set());
  useEffect(() => {
    if (!r) navigation.goBack();
  }, [r, navigation]);
  const name = r ? peerName(r.peer) : '';
  const v = useMemo(
    () => (r ? winView(d.entries, { mine: !r.mine, name, open: !isFinal(r.f.state), have: d.have, last: d.last, takes: d.takes, tr: (k, o) => tr(k, o as never) as unknown as string }) : null),
    [r, d, name, tr],
  );
  if (!r || !v) return null;
  const flip = (k: string) =>
    setOpen((x) => {
      const n = new Set(x);
      if (n.has(k)) n.delete(k);
      else n.add(k);
      return n;
    });
  const notes = (ns: string[]) => ns.map((x) => <Text key={x} style={[s.small, { color: t.textSub }]}>{x}</Text>);
  const step = (x: WinStep) => {
    const can = !!x.output;
    const shown = open.has(x.key);
    return (
      <View key={x.key} style={{ gap: 4 }}>
        <Pressable accessibilityRole={can ? 'button' : 'text'} disabled={!can} onPress={() => flip(x.key)} style={st.stepRow}>
          <Text selectable style={[x.mono ? { fontFamily: MONO, fontSize: 14 } : s.small, { flex: 1, color: t.textBody }]}>{x.mono ? `$ ${x.label}` : x.label}</Text>
          {can ? <Sym name={shown ? 'chevron.up' : 'chevron.down'} else={shown ? 'chevronUp' : 'chevronDown'} size={12} color={t.chevron} /> : null}
        </Pressable>
        {x.error ? <Text style={[s.small, { color: t.redText }]}>{tr('askWin.error')}</Text> : null}
        {x.running ? <Text style={[s.small, { color: t.textSub }]}>{tr('askWin.running')}</Text> : null}
        {shown && x.output ? (
          <ScrollView horizontal style={[st.out, { backgroundColor: t.secondary }]}>
            <Text selectable style={{ fontFamily: MONO, fontSize: 13, lineHeight: 18, color: t.text }}>{x.output}</Text>
          </ScrollView>
        ) : null}
        {notes(x.notes)}
      </View>
    );
  };
  const row = (x: WinRow) => {
    switch (x.kind) {
      case 'you':
        return (
          <View key={x.key} style={{ alignItems: 'flex-end', gap: 4 }}>
            <Text style={[s.small, { color: t.textSub }]}>{x.who}</Text>
            {x.text ? (
              <View style={[st.bubble, { backgroundColor: t.secondary }]}>
                <Text selectable style={[s.body, { color: t.text }]}>{x.text}</Text>
              </View>
            ) : null}
            {x.files.length ? <Text style={[s.small, { color: t.textSub }]}>{x.files.join('、')}</Text> : null}
            {notes(x.notes)}
          </View>
        );
      case 'ai':
        return (
          <View key={x.key} style={{ gap: 4 }}>
            <Text selectable style={[s.body, { color: t.text }]}>{x.text}</Text>
            {notes(x.notes)}
          </View>
        );
      case 'fold': {
        const shown = open.has(x.key);
        return (
          <View key={x.key} style={{ gap: 8 }}>
            <Pressable accessibilityRole="button" onPress={() => flip(x.key)} style={st.stepRow}>
              <Text style={[s.small, { flex: 1, color: x.failed ? t.redText : t.textSub }]}>{x.summary}</Text>
              <Sym name={shown ? 'chevron.up' : 'chevron.down'} else={shown ? 'chevronUp' : 'chevronDown'} size={12} color={t.chevron} />
            </Pressable>
            {shown ? <View style={[st.steps, { borderLeftColor: t.separator }]}>{x.steps.map(step)}</View> : null}
          </View>
        );
      }
      case 'end':
        return (
          <Text key={x.key} style={[s.small, { color: t.textSub, textAlign: 'center' }]}>
            {x.text}
          </Text>
        );
    }
  };
  return (
    <Page title={v.title}>
      <Text style={[s.small, { color: t.textSub, paddingHorizontal: 18 }]}>{v.note}</Text>
      {v.empty ? <Text style={[s.body, { color: t.textSub, paddingHorizontal: 18 }]}>{v.empty}</Text> : <View style={{ gap: 16, paddingHorizontal: 18 }}>{v.rows.map(row)}</View>}
      {v.foot.map((x) => (
        <Text key={x} style={[s.small, { color: t.textSub, paddingHorizontal: 18, textAlign: 'center' }]}>
          {x}
        </Text>
      ))}
    </Page>
  );
}
const st = StyleSheet.create({
  bubble: { maxWidth: '85%', borderRadius: 18, borderCurve: 'continuous', paddingHorizontal: 14, paddingVertical: 9 },
  stepRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  steps: { borderLeftWidth: 2, paddingLeft: 12, gap: 10 },
  out: { borderRadius: 10, padding: 10, maxHeight: 360 },
});
