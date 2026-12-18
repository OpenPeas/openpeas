// All exchanges: what people said, Q and A of both clones, and progress, from top to bottom by time; one section per day when spanning several days.
import React, { useEffect, useMemo, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { useTheme } from '../../theme/ThemeProvider';
import { Sym } from '../../ui/native';
import { Page } from '../../ui/page';
import type { ChatMsg } from '../../people/repo.ts';
import { askBook, peerName, useAsk, useAsks, useCovered, useViewOpts } from '../../people/ask/app.ts';
import { splitMeaning } from '../../people/ask/gloss.ts';
import type { Question } from '../../people/ask/fold.ts';
import { byDays, clockOf, logRows, type LogRow } from '../../people/ask/view.ts';
import { AnswerSheet } from './AskDetailScreen';
import { Covered, Me, Person, styles as s, Tag, useAskToast, Words } from './parts';
import { useReport } from './report';

export function AskLogScreen({ navigation, route }: { navigation: any; route: any }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const o = useViewOpts();
  const n = useAsks();
  const id: string = route.params?.id;
  const r = useAsk(id);
  const [said, setSaid] = useState<ChatMsg[]>([]);
  const [asked, setAsked] = useState<Question | null>(null);
  const [toast, say] = useAskToast(`log:${id}`);
  const name = r ? peerName(r.peer) : '';
  const [report, onTheirs] = useReport(r?.peer ?? '', name, id, say);
  useEffect(() => {
    if (!r) navigation.goBack();
    else void askBook()?.said(id).then(setSaid);
  }, [id, n, !r, navigation]);
  const covered = useCovered(r, said);
  const title = String(r?.f.fields.title ?? '');
  const days = useMemo(() => (r ? byDays(logRows(r, said, o), o) : []), [r, said, o]);
  if (!r) return null;
  const row = (x: LogRow) => {
    const can = !!x.question_id;
    return (
      <Pressable key={x.key} accessibilityRole={can ? 'button' : 'text'} disabled={!can && !x.theirs} onPress={can ? () => setAsked(r.f.questions.find((q) => q.question_id === x.question_id) ?? null) : undefined} onLongPress={x.theirs ? () => onTheirs(x.theirs!) : undefined} style={({ pressed }) => [st.row, pressed && can ? { backgroundColor: t.secondary } : null]}>
        <Text style={[s.small, { width: 44, color: t.textSub, fontVariant: ['tabular-nums'] }]}>{clockOf(x.at)}</Text>
        <View style={{ flex: 1 }}>
          <View style={[s.headRow, { gap: 6 }]}>
            {x.face === 'me' ? <Me size={18} /> : x.face === 'peer' ? <Person account={r.peer} size={18} /> : null}
            <Text style={[s.small, { flexShrink: 1, color: t.textSub }]}>{x.who}</Text>
          </View>
          <Words x={x.text} onLong={x.theirs ? () => onTheirs(x.theirs!) : undefined} style={[s.body, { color: t.text }]} />
          {x.sub ? <Words x={x.sub} style={[s.note, splitMeaning(x.text)[1] ? { marginTop: 8 } : null, { color: x.warmSub ? t.accentText : t.textBody, fontWeight: x.warmSub ? '600' : '400' }]} /> : null}
          {x.tag ? <Tag text={x.tag} /> : null}
        </View>
        {can ? <View style={{ alignSelf: 'center' }}><Sym name="chevron.right" else="chevronRight" size={14} color={t.chevron} /></View> : null}
      </Pressable>
    );
  };
  return (
    <Covered.Provider value={covered}>
    <View style={{ flex: 1 }}>
      <Page title={tr('ask.log')} sub={covered.some((x) => title.includes(x)) ? tr('contactChat.masked') : title} toast={toast}>
        {days.map((d, i) => (
          <React.Fragment key={d.key}>
            <Text accessibilityRole="header" lineBreakStrategyIOS="standard" style={[s.small, { color: t.textSub, paddingHorizontal: 18 }]}>{i === 0 ? `${d.title} · ${tr('ask.logNote')}` : d.title}</Text>
            <View style={[s.list, { backgroundColor: t.card }]}>
              {d.rows.map((x, k) => (
                <React.Fragment key={x.key}>
                  {row(x)}
                  {k < d.rows.length - 1 ? <View style={[s.sep, { marginLeft: 70, backgroundColor: t.separator }]} /> : null}
                </React.Fragment>
              ))}
            </View>
          </React.Fragment>
        ))}
      </Page>
      <AnswerSheet r={r} q={asked} onDismiss={() => setAsked(null)} onMine={(q) => (setAsked(null), setTimeout(() => navigation.navigate('AskAnswer', { id, q: q.question_id }), 300))} />
      {report}
    </View>
    </Covered.Provider>
  );
}
const st = StyleSheet.create({ row: { flexDirection: 'row', alignItems: 'flex-start', gap: 10, paddingHorizontal: 16, paddingVertical: 12 } });
