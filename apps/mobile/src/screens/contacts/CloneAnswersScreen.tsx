// 'Fill in a few answers': a few things the clone has been saving up (asked by several people, missing information), at most one card a day.
// Uses the existing 'answer a few questions' card, one question per item; once answered the clone remembers, and answers the same way when others ask later. If it was handled elsewhere, go back.
import React, { useEffect, useRef } from 'react';
import { Text } from 'react-native';
import { useTranslation } from 'react-i18next';
import { useTheme } from '../../theme/ThemeProvider';
import { Page } from '../../ui/page';
import { Parts } from '../pane/DecisionCard';
import { Block, styles as s } from '../ask/parts';
import { answersOf, answerText, partsOf } from '../../people/ask/view.ts';
import { clone, cloneBox, useCloneRev } from '../../people/cloneApp.ts';

export function CloneAnswersScreen({ navigation, route }: { navigation: any; route: any }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  useCloneRev();
  const id: string = route.params?.id;
  const n = cloneBox().notices[id];
  const qs = (n?.questions ?? []).map((q) => ({ question_id: q.question_id, text: q.text.replace(/^\d+[.、]\s*/, ''), options: [] }));
  const left = useRef(false);
  const none = !qs.length;
  useEffect(() => {
    if (!none || left.current) return;
    left.current = true;
    navigation.goBack();
  }, [none, navigation]);
  if (none) return null;
  const send = (choice: string) => {
    if (!clone.answers(id, answersOf(qs, choice).map((a) => ({ question_id: a.question_id, text: answerText(a) })))) return;
    left.current = true;
    navigation.goBack();
  };
  return (
    <Page title={tr('contactChat.yourClone')} typing>
      <Block gap={14}>
        <Text accessibilityRole="header" style={[s.topTitle, { color: t.text }]}>{tr('home.ask.fillTitle', { n: qs.length })}</Text>
        <Parts key={qs.map((q) => q.question_id).join()} id={`clone-fill:${id}`} parts={partsOf(qs as never)} headed locked={false} shakeAt={0} note={tr('clone.fillNote')} onSend={send} />
      </Block>
    </Page>
  );
}
