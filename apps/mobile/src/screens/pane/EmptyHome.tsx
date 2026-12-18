// When Home has nothing to manage: not just one bare sentence, but things that are really useful - right after install, "a few steps to get started"; at other times
// a grey line at the top "Nothing needs you now", an orange "New task", and below, only if present: start from a project (the latest 5, tapping starts a new task in that project),
// time to look back (the same data as the Today page), "Think again"; "The 3 most recently finished" was removed, since with tasks Home already has "Recent tasks". Each block uses the section titles and row cards Home already has, looking like the rest of Home.
import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { useTheme } from '../../theme/ThemeProvider';
import { space } from '../../theme/tokens';
import { Sym } from '../../ui/native';
import { PillButton } from '../../ui/kit';
import { Head, Row, rowCard } from './HomeRows';
import { ThinkAgainButton, ThinkAgainNote, useDailyOff } from '../today/ThinkAgain';
import { dueRevisits } from '../today/model.ts';
import { localDay } from '../../sync/daily.ts';
import { useDaily, useSyncPick } from '../../sync/store.ts';
import { qid } from '../../sync/multi.ts';
import { whenAt } from '../../ui/fmt';
import { useFirstSteps, type Step } from './firstSteps.ts';
import type { Project, Task } from '../../sync/ledger.ts';

const SHOW_PROJECTS = 5;

export function EmptyHome({ navigation, onEnableDaily }: { navigation: any; onEnableDaily: () => void }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const s = useSyncPick((v) => ({ ledger: v.ledger, computers: v.computers }));
  const batch = useDaily();
  const now = Date.now();
  const tasks = s.ledger?.tasks ?? [];
  const projects = [...(s.ledger?.projects ?? [])].filter((p) => p.exists).sort((a, b) => (Date.parse(b.last_used) || 0) - (Date.parse(a.last_used) || 0)).slice(0, SHOW_PROJECTS);
  const lastIn = (p: Project): Task | undefined =>
    tasks.filter((x) => x.project === p.name && (!p.pc_label || x.pc_label === p.pc_label)).sort((a, b) => (Date.parse(b.last_activity) || 0) - (Date.parse(a.last_activity) || 0))[0];
  const revisits = batch ? dueRevisits(batch, localDay(now)).slice(0, 3) : [];
  const dailyOn = !useDailyOff(batch?.pc, !batch);
  // Old tasks brought in from before install do not count as "opening the first task"
  const steps = useFirstSteps({ pc: s.computers.length > 0, task: tasks.some((x) => !x.history), daily: dailyOn });
  const multi = s.computers.length > 1;
  const batchRev = batch ? `${batch.day}#${batch.revision}` : '';

  return (
    <View style={{ gap: 12 }}>
      {/* Open the first task: a sentence is already placed in the input box, pick a project and tap send to start */}
      {steps ? <FirstSteps steps={steps} onTask={() => navigation.navigate('NewTask', { text: tr('home.firstPrompt') })} onDaily={onEnableDaily} /> : null}
      <Text style={[styles.quiet, { color: t.textSub }]}>{tr('home.emptyTitle')}</Text>
      <PillButton kind="primary" label={tr('pane.newTask')} onPress={() => navigation.navigate('NewTask')} />

      {projects.length ? (
        <>
          <Head title={tr('home.fromProject')} />
          {projects.map((p) => {
            const last = lastIn(p);
            const when = whenAt(last?.last_activity ?? p.last_used, now, tr);
            return (
              <Row
                key={p.id}
                project={multi ? undefined : null}
                pc={multi ? p.pc_label : undefined}
                title={p.name}
                sub={last ? tr('home.lastIn', { task: last.name }) : undefined}
                time={when}
                label={tr('home.newIn', { name: p.name })}
                onPress={() => navigation.navigate('NewTask', { projectId: p.id })}
              />
            );
          })}
        </>
      ) : null}

      {revisits.length && batch ? (
        <>
          <Head title={tr('today.revisit')} />
          {revisits.map((r) => (
            <Row
              key={r.item_id || r.stable_key}
              title={r.title}
              sub={r.note}
              subLines={2}
              onPress={() =>
                navigation.navigate('NewTask', {
                  projectId: r.project_key ? qid(batch.pc, r.project_key) : undefined,
                  text: tr('today.revisitSay', { title: r.title }),
                  daily: { batch_id: batch.batch_id, item_id: r.item_id, stable_key: r.stable_key },
                })
              }
            />
          ))}
        </>
      ) : null}


      {/* The same "Think again" on the right of "Today's suggestions" (when off it is "Turn on daily suggestions"), same as the Today page */}
      {/* The Today page is only entered from here (the second bottom-bar slot was changed to "Contacts"): with no suggestions the "All >" is still kept */}
      <Head title={tr('home.suggestions')} right={tr('home.all')} onRight={() => navigation.navigate('Today')} action={<ThinkAgainButton pc={batch?.pc} off={!dailyOn} batchRev={batchRev} onEnable={onEnableDaily} />} />
      <ThinkAgainNote pc={batch?.pc} />
    </View>
  );
}

/** Just installed: a few steps to get started, ticked off as each is done, no longer shown once all are done. Tapping an undone step goes to do it. */
function FirstSteps({ steps, onTask, onDaily }: { steps: Step[]; onTask: () => void; onDaily: () => void }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const next = steps.find((x) => !x.done)?.key;
  const go: Partial<Record<Step['key'], () => void>> = { task: onTask, daily: onDaily };
  return (
    <View style={[rowCard(t), styles.steps]}>
      <Text style={[styles.stepsTitle, { color: t.text }]}>{tr('home.firstTitle')}</Text>
      {steps.map((x) => {
        const on = x.key === next;
        const press = !x.done ? go[x.key] : undefined;
        return (
          <Pressable key={x.key} disabled={!press} accessibilityRole={press ? 'button' : undefined} accessibilityState={{ checked: x.done }} onPress={press} style={({ pressed }) => [styles.step, pressed ? { opacity: 0.55 } : null]}>
            <Sym name={x.done ? 'checkmark.circle.fill' : 'circle'} else={x.done ? 'checkOption' : 'typeQuestion'} size={21} weight="regular" color={x.done ? t.green : t.textFaint} />
            <View style={{ flex: 1, gap: 1 }}>
              <Text style={{ color: x.done ? t.textSub : t.text, fontSize: 16, lineHeight: 21, fontWeight: on ? '600' : '400' }}>{tr(`home.first_${x.key}`)}</Text>
              {on ? <Text style={{ color: t.textSub, fontSize: 14, lineHeight: 19 }}>{tr(`home.first_${x.key}Hint`)}</Text> : null}
            </View>
            {press ? <Sym name="chevron.right" else="chevronRight" size={12} color={t.textSub} /> : null}
          </Pressable>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  quiet: { fontSize: 15, lineHeight: 20, textAlign: 'center', marginTop: 6 },
  steps: { paddingLeft: space.rowLeft, paddingRight: space.rowRight, paddingVertical: 14, gap: 10 },
  stepsTitle: { fontSize: 17, lineHeight: 22, fontWeight: '600', marginBottom: 2 },
  step: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 44 },
});
