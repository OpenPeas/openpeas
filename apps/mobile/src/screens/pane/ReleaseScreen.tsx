// Publish a new version: spells out what goes into this release and how it will ship; "Have the window publish a new version" sends that message to the window for you.
// Only for projects with a release check hooked up (the PC sends a release card). Release scripts that need a typed "yes" can't be driven from the phone; go back to the PC.
import React, { useEffect, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { Group, GroupHead, Muted } from '../../ui/primitives';
import { Empty, Page } from '../../ui/page';
import { useTheme } from '../../theme/ThemeProvider';
import { computerOf, sync, useSendStatus, useSync } from '../../sync/store.ts';
import { qid, splitQid } from '../../sync/multi.ts';
import type { Card } from '../../sync/ledger.ts';
import { BigButton } from '../../ui/buttons';
import { Chevron } from '../../ui/kit';
import { flat, shortProject, whenAt, withWhen } from '../../ui/fmt.ts';
import { fullDate } from '../../i18n/lang.ts';

export function ReleaseScreen({ route, navigation }: { route: any; navigation: any }) {
  const t = useTheme();
  const { t: tr, i18n } = useTranslation();
  const s = useSync();
  const cardId: string = route.params?.cardId ?? '';
  const card = s.ledger?.cards.find((c) => c.id === cardId) as Extract<Card, { kind: 'release' }> | undefined;
  const [msgId, setMsgId] = useState<string | null>(null);
  const st = useSendStatus(msgId);
  const online = computerOf(s, cardId)?.online ?? false;
  const now = Date.now();

  // Delivered: return to task details; the commands the window runs next show up as the usual decision bar
  useEffect(() => {
    if (st?.kind === 'acked' || st?.kind === 'done') navigation.goBack();
  }, [st, navigation]);

  if (!card) return <Page title=""><Empty title={tr('release.gone')} /></Page>;
  const items = card.items ?? [];
  const pc = splitQid(cardId).pc;
  const sending = !!msgId && st?.kind === 'sending';
  const last = card.last_release_at || card.live_version ? tr('release.last', { date: card.last_release_at ? fullDate(Date.parse(card.last_release_at), i18n.language) : '—', version: card.live_version ?? '—' }) : undefined;
  return (
    <Page
      title={tr('release.name')}
      sub={shortProject(card.project)}
      footer={
        <>
          <Text style={{ color: t.textSub, fontSize: 14, lineHeight: 19, textAlign: 'center' }}>{tr('pane.willSay', { text: card.say ?? tr('release.say', { project: card.project, n: items.length }) })}</Text>
          <BigButton
            n={1}
            status={sending && online ? 'busy' : undefined}
            disabled={sending}
            label={sending ? tr(online ? 'pane.sending' : 'pane.queued', { choice: tr('release.go') }) : tr('release.go')}
            onPress={() => setMsgId(sync.answer(cardId, 'release'))}
          />
        </>
      }
    >
      <GroupHead>{tr('release.carry')}</GroupHead>
      <Group>
        {items.map((it, i) => (
          <React.Fragment key={it.task_id}>
            <Pressable accessibilityRole="button" onPress={() => navigation.navigate('TaskDetail', { id: pc ? qid(pc, it.task_id) : it.task_id, from: tr('release.back') })} style={({ pressed }) => [styles.row, pressed ? { backgroundColor: t.secondary } : null]}>
              <View style={{ flex: 1, gap: 2 }}>
                <Text style={{ color: t.text, fontSize: 17, lineHeight: 22 }}>{it.name}</Text>
                {whenAt(it.merged_at, now, tr) ? <Text style={{ color: t.textSub, fontSize: 15, lineHeight: 20, fontVariant: ['tabular-nums'] }}>{withWhen('tasks.agoMerged', whenAt(it.merged_at, now, tr)!, tr)}</Text> : null}
              </View>
              <Chevron />
            </Pressable>
            {i < items.length - 1 ? <View style={[styles.sep, { backgroundColor: t.separator }]} /> : null}
          </React.Fragment>
        ))}
      </Group>
      {last ? <Muted>{flat(last)}</Muted> : null}
      <GroupHead>{tr('release.how')}</GroupHead>
      <Group style={styles.how}>
        {[tr('release.how1'), tr('release.how2'), tr('release.how3')].map((x, i) => (
          <View key={i} style={{ flexDirection: 'row', gap: 8 }}>
            <Text style={{ color: t.textSub, fontSize: 16, lineHeight: 23, fontVariant: ['tabular-nums'] }}>{`${i + 1}.`}</Text>
            <Text style={{ flex: 1, color: t.text, fontSize: 16, lineHeight: 23 }}>{x}</Text>
          </View>
        ))}
      </Group>
    </Page>
  );
}

const styles = StyleSheet.create({
  row: { minHeight: 52, flexDirection: 'row', alignItems: 'center', gap: 10, paddingLeft: 18, paddingRight: 16, paddingVertical: 12 },
  sep: { height: StyleSheet.hairlineWidth, marginLeft: 18 },
  how: { paddingHorizontal: 18, paddingVertical: 16, gap: 10 },
});
