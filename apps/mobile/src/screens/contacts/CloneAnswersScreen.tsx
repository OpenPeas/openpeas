// 'Fill in a few answers': a few things the clone has been saving up (asked by several people, missing information), at most one card a day.
// Each question says who asked it (the names they gave), with a box to write the answer in right under it, and "Skip for now"
// (there are no options, so no "None of these, write my own"). What is answered or
// skipped is sent, the rest stays on the card for later; once answered the clone remembers, and answers the same way when
// others ask later. If it was handled elsewhere, go back.
import React, { useEffect, useRef, useState } from 'react';
import { Keyboard, Pressable, Text, TextInput, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { useTheme } from '../../theme/ThemeProvider';
import { Page } from '../../ui/page';
import { BigButton } from '../../ui/buttons';
import { SelText } from '../../ui/Selectable';
import { writeBox } from '../../ui/writeBox.ts';
import { Block, styles as s, warmBg } from '../ask/parts';
import { clone, cloneBox, useCloneRev } from '../../people/cloneApp.ts';
import type { Said } from '../../people/clone.ts';
import { askedLine } from '../../people/askedLine.ts';

type Q = { question_id: string; text: string; asked_by?: string[]; asked_n?: number };

export function CloneAnswersScreen({ navigation, route }: { navigation: any; route: any }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  useCloneRev();
  const id: string = route.params?.id;
  const n = cloneBox().notices[id];
  const qs: Q[] = (n?.questions ?? []).map((q) => ({ ...q, text: q.text.replace(/^\d+[.、]\s*/, '') }));
  const [words, setWords] = useState<Record<string, string>>({});
  const [skipped, setSkipped] = useState<Record<string, boolean>>({});
  const left = useRef(false);
  const none = !qs.length;
  useEffect(() => {
    if (!none || left.current) return;
    left.current = true;
    navigation.goBack();
  }, [none, navigation]);
  if (none) return null;
  const list: Said[] = qs.flatMap((q): Said[] => (skipped[q.question_id] ? [{ question_id: q.question_id, skip: true }] : (words[q.question_id] ?? '').trim() ? [{ question_id: q.question_id, text: words[q.question_id] }] : []));
  const send = () => {
    if (!list.length) return;
    Keyboard.dismiss();
    if (!clone.answers(id, list)) return;
    left.current = true;
    navigation.goBack();
  };
  return (
    <Page title={tr('contactChat.yourClone')} typing>
      <Block gap={14}>
        <Text accessibilityRole="header" style={[s.topTitle, { color: t.text }]}>{tr('home.ask.fillTitle', { n: qs.length })}</Text>
        {qs.map((q) => {
          const who = askedLine(q, tr);
          const off = !!skipped[q.question_id];
          return (
            <View key={q.question_id} style={{ gap: 10, marginTop: 4 }}>
              {who ? <Text style={{ color: t.accentText, fontSize: 14, lineHeight: 18, fontWeight: '600', marginBottom: -4 }}>{who}</Text> : null}
              <SelText lineBreakStrategyIOS="standard" style={{ color: off ? t.textSub : t.text, fontSize: 18, fontWeight: '700', lineHeight: 25 }}>{q.text}</SelText>
              {off ? (
                <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 12 }}>
                  <Text style={{ flex: 1, color: t.textSub, fontSize: 15, lineHeight: 20 }}>{tr('clone.skipped')}</Text>
                  <Pressable accessibilityRole="button" hitSlop={10} onPress={() => setSkipped((x) => ({ ...x, [q.question_id]: false }))}>
                    <Text style={{ color: t.accentText, fontSize: 15, lineHeight: 20, fontWeight: '600' }}>{tr('clone.undoSkip')}</Text>
                  </Pressable>
                </View>
              ) : (
                <>
                  <TextInput
                    multiline
                    value={words[q.question_id] ?? ''}
                    onChangeText={(w) => setWords((x) => ({ ...x, [q.question_id]: w }))}
                    maxLength={1000}
                    placeholder={tr('detail.ownPlaceholder')}
                    placeholderTextColor={t.textSub}
                    accessibilityLabel={q.text}
                    style={[writeBox.own, { color: t.text, backgroundColor: warmBg(t) }]}
                  />
                  {(words[q.question_id] ?? '').trim() ? null : (
                    <Pressable accessibilityRole="button" hitSlop={10} onPress={() => setSkipped((x) => ({ ...x, [q.question_id]: true }))} style={{ alignSelf: 'flex-start' }}>
                      <Text style={{ color: t.accentText, fontSize: 15, lineHeight: 20, fontWeight: '600' }}>{tr('clone.skip')}</Text>
                    </Pressable>
                  )}
                </>
              )}
            </View>
          );
        })}
        <View style={{ gap: 8, marginTop: 4 }}>
          <BigButton n={list.length ? 1 : 3} label={tr('clone.tellClone')} disabled={!list.length} onPress={list.length ? send : undefined} feel="done" />
          <Text style={[s.sub, { color: t.textSub, textAlign: 'center' }]}>{tr('clone.fillNote')}</Text>
        </View>
      </Block>
    </Page>
  );
}
