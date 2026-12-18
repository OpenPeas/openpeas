// Detail of one suggestion (TodayX1): what it is, why it is suggested, what to do, who does it and whether it costs money,
// what Claude saw in the records goes in the "Details" folded by default (the old "basis" and "verification" were hard to understand); the actions are pinned at the bottom, within thumb reach.
import { haptic } from '../../ui/native';
import React, { useState } from 'react';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { Button, Group, GroupHead, Muted } from '../../ui/primitives';
import { Empty, Page } from '../../ui/page';
import { useTheme } from '../../theme/ThemeProvider';
import { useDaily, useSync } from '../../sync/store.ts';
import { firstButton, taskForRef, whoLine } from './model.ts';
import { qid, splitQid } from '../../sync/multi.ts';
import { act, feedback, useHandled, type HandledKind } from './handled.ts';
import { animateNextLayout } from '../../ui/kit';
import { Btn } from '../../ui/btn';
import { Sym } from '../../ui/native';
import { useDraft } from '../../ui/drafts.ts';
import { flat, shortProject } from '../../ui/fmt.ts';
import { writeBox } from '../../ui/writeBox.ts';

/** One card per paragraph: shared by suggestion and "time to look back" details */
export function Words({ title, children }: { title?: string; children: string }) {
  const t = useTheme();
  return (
    <Group style={styles.card}>
      {title ? <Text accessibilityRole="header" style={{ color: t.text, fontSize: 20, lineHeight: 27, fontWeight: '700' }}>{title}</Text> : null}
      <Text selectable style={{ color: title ? t.textBody : t.text, fontSize: 17, lineHeight: 25 }}>{children}</Text>
    </Group>
  );
}

/**
 * The buttons at the bottom: exactly the same as the card on the Today page —
 * one row, left to right "Ignore", "Later", with the primary button taking the remaining width, the same glass button (ui/btn, the row of TodoCard in TodayScreen).
 * The one that the outer card lacks ("Already done", "Stop reminding") is not squeezed into this row; it is a separate identical light button below (same as Mac); the bottom still has two small lines explaining Later and Ignore.
 */
export type Act = { label: string; run: () => void };
export function Actions({ main, ignore, later, extra, note }: { main?: Act; ignore: Act; later?: Act; extra?: Act; note: string }) {
  const t = useTheme();
  return (
    <>
      <View style={styles.btnRow}>
        <Btn kind="plain" label={ignore.label} onPress={ignore.run} style={main ? styles.small : styles.grow} />
        {later ? <Btn kind="plain" label={later.label} onPress={later.run} style={main ? styles.small : styles.grow} /> : null}
        {main ? <Btn kind="main" label={main.label} onPress={main.run} style={styles.grow} /> : null}
      </View>
      {extra ? <Btn kind="plain" label={extra.label} onPress={extra.run} style={styles.extra} /> : null}
      <Text style={{ color: t.textSub, fontSize: 13, lineHeight: 18, textAlign: 'center' }}>{note.split(/\s*·\s*/).join('\n')}</Text>
    </>
  );
}

export function SuggestionScreen({ route, navigation }: { route: any; navigation: any }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const batch = useDaily();
  const s = useSync();
  const handled = useHandled();
  const [openRecords, setOpenRecords] = useState(false);
  // "Tell Claude": the sentence written, whether it was recorded
  const [note, setNote] = useDraft('tell:' + (route.params?.itemId ?? ''), '', (v) => !v);
  const [noted, setNoted] = useState(false);
  const [writing, setWriting] = useState(false);
  const it = batch?.suggestions.find((x) => x.item_id === route.params?.itemId);
  if (!batch || !it) return <Page title={tr('home.suggestions')}><Empty title={tr('today.expiredItem')} /></Page>;

  const project = s.ledger?.projects?.find((p) => p.id === qid(batch.pc, it.project_key ?? ''))?.name;
  const tasks = (s.ledger?.tasks ?? []).filter((x) => splitQid(x.id).pc === batch.pc);
  const refTask = taskForRef(tasks, it.task_ref);
  // Done, Later, Ignore, Stop reminding: settling a small matter, one decisive tap
  const does = (kind: HandledKind) => () => (haptic('done'), act(batch, it, kind), navigation.goBack());
  const mine = it.action_kind === 'cannot_help';
  // Primary button: Start; if the task already exists, open it; if Claude cannot help, "Done"
  const main = mine
    ? { label: tr('today.done'), run: does('done') }
    : firstButton(it, tasks) === 'openTask' && refTask
      ? { label: tr('today.openTask'), run: () => navigation.navigate('TaskDetail', { id: refTask, from: tr('tab.today') }) }
      : {
          label: tr('today.start'),
          run: () =>
            navigation.navigate('NewTask', {
              projectId: it.project_key ? qid(batch.pc, it.project_key) : undefined,
              text: it.title,
              daily: { batch_id: batch.batch_id, item_id: it.item_id, stable_key: it.stable_key },
            }),
        };
  // Ignore | Later | primary button, the same row as the outer card; "Don't mention again" was removed, and not mentioning later is now expressed by the reason chosen after Ignore.
  // Claude could do it but you already did: "Already done" (in the detail, not on the card), a separate button under that row
  const extra = mine ? undefined : { label: tr('today.doneAlready'), run: does('done') };
  return (
    <Page
      title={tr('home.suggestions')}
      sub={project ? shortProject(project) : undefined}
      typing
      // While typing, the buttons make way and leave room for the keyboard
      footer={handled.has(it.item_id) || writing ? <View /> : <Actions main={main} ignore={{ label: tr('today.ignore'), run: does('ignore') }} later={{ label: tr('today.later'), run: does('later') }} extra={extra} note={tr('today.laterIgnoreNote')} />}
    >
      {it.why ? (
        <Words title={it.title}>{it.why}</Words>
      ) : (
        <Group style={styles.card}><Text accessibilityRole="header" style={{ color: t.text, fontSize: 20, lineHeight: 27, fontWeight: '700' }}>{it.title}</Text></Group>
      )}
      {it.detail ? (
        <>
          <GroupHead>{tr('today.what')}</GroupHead>
          <Words>{it.detail}</Words>
        </>
      ) : null}
      <Muted>{[flat(whoLine(it, tr)), it.requires_human && !mine ? tr('today.requiresHuman') : ''].filter(Boolean).join('\n')}</Muted>

      {it.basis.length ? (
        <Group>
          <Pressable accessibilityRole="button" accessibilityState={{ expanded: openRecords }} onPress={() => (animateNextLayout(), setOpenRecords((v) => !v))} style={({ pressed }) => [styles.fold, pressed ? { backgroundColor: t.secondary } : null]}>
            <Text style={{ flex: 1, color: t.text, fontSize: 17, lineHeight: 22 }}>{tr('today.records')}</Text>
            <Sym name={openRecords ? 'chevron.up' : 'chevron.down'} else={openRecords ? 'chevronUp' : 'chevronDownSmall'} size={12} color={t.textSub} />
          </Pressable>
          {openRecords ? (
            <View style={{ gap: 8, paddingHorizontal: 18, paddingBottom: 16 }}>
              {it.basis.map((b, i) => (
                <Text key={i} style={{ color: t.textSub, fontSize: 15, lineHeight: 21 }}>{b.text}</Text>
              ))}
            </View>
          ) : null}
        </Group>
      ) : null}

      {/* Tell Claude: one sentence, read the next time suggestions are made, taking priority over its own inference */}
      <GroupHead>{tr('today.tellClaude')}</GroupHead>
      {noted ? (
        <Muted>{tr('today.tellSaved')}</Muted>
      ) : (
        <>
          <TextInput
            value={note}
            onChangeText={setNote}
            onFocus={() => setWriting(true)}
            onBlur={() => setWriting(false)}
            placeholder={tr('today.tellPlaceholder')}
            placeholderTextColor={t.textSub}
            multiline
            style={[writeBox.own, { borderRadius: 24, color: t.text, backgroundColor: t.card }]}
            accessibilityLabel={tr('today.tellClaude')}
          />
          {note.trim() ? (
            <Button
              label={tr('today.tellSend')}
              kind="secondary"
              onPress={() => {
                animateNextLayout();
                feedback(batch, it, { note: note.trim() });
                setNoted(true);
                setNote('');
              }}
            />
          ) : (
            <Muted>{tr('today.tellSmall')}</Muted>
          )}
        </>
      )}
    </Page>
  );
}

const styles = StyleSheet.create({
  card: { paddingHorizontal: 18, paddingVertical: 16, gap: 8 },
  fold: { minHeight: 52, flexDirection: 'row', alignItems: 'center', gap: 10, paddingLeft: 18, paddingRight: 16, paddingVertical: 12 },
  // The same numbers as that row in TodayScreen (btnRow, small)
  btnRow: { flexDirection: 'row', gap: 10 },
  small: { minWidth: 76 },
  grow: { flex: 1 },
  extra: { alignSelf: 'center' },
});
