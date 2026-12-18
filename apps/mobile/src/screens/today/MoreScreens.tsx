// Two detail pages of Today: the detail of "time to look back" (TodayX2) and "how this suggestion came about" (TodayX3, entry not placed yet).
// Only what the protocol provides is shown: what is missing is not shown, what cannot be measured says "cannot measure yet".
import { haptic } from '../../ui/native';
import React from 'react';
import { useTranslation } from 'react-i18next';
import { Group, GroupHead, Muted, Row } from '../../ui/primitives';
import { Empty, Page } from '../../ui/page';
import { useDaily, useSync } from '../../sync/store.ts';
import { qid } from '../../sync/multi.ts';
import { flat, shortProject } from '../../ui/fmt.ts';
import { hhmm } from '../pane/model.ts';
import { act, useHandled, type HandledKind } from './handled.ts';
import { Actions, Words } from './SuggestionScreen';

export function RevisitScreen({ route, navigation }: { route: any; navigation: any }) {
  const { t: tr } = useTranslation();
  const batch = useDaily();
  const s = useSync();
  const handled = useHandled();
  const r = batch?.revisit.find((x) => x.item_id === route.params?.itemId);
  if (!batch || !r) return <Page title={tr('today.revisit')}><Empty title={tr('today.expiredItem')} /></Page>;
  const project = s.ledger?.projects?.find((p) => p.id === qid(batch.pc, r.project_key ?? ''))?.name;
  const say = tr('today.revisitSay', { title: r.title });
  // Done, Later, Ignore, Stop reminding: settling a small matter, one decisive tap
  const does = (kind: HandledKind) => () => (haptic('done'), act(batch, r, kind), navigation.goBack());
  const start = () =>
    navigation.navigate('NewTask', {
      projectId: r.project_key ? qid(batch.pc, r.project_key) : undefined,
      text: say,
      daily: { batch_id: batch.batch_id, item_id: r.item_id, stable_key: r.stable_key },
    });
  return (
    <Page
      title={tr('today.revisit')}
      sub={project ? shortProject(project) : undefined}
      footer={
        handled.has(r.item_id) ? undefined : (
          <Actions
            main={{ label: tr('today.start'), run: start }}
            // Same row as the "time to look back" card outside on the Today page: Ignore (remind again tomorrow) | Later | Start;
            // "time to look back" can also be put off; "Stop reminding" is not on the outer card, it is a separate button under that row
            ignore={{ label: tr('today.ignore'), run: does('snooze') }}
            later={{ label: tr('today.later'), run: does('later') }}
            extra={{ label: tr('today.stopReminding'), run: does('stop_reminding') }}
            // What the three buttons mean (the same sentence as Mac's today.hintRevisit)
            note={tr('today.revisitBtnHint')}
          />
        )
      }
    >
      {/* The original words exist only after installing and with the user's consent to show them; without them only the summary of the scheduled task is written, not tappable */}
      <Words title={r.title}>{r.source_quote ?? r.note ?? ''}</Words>
      <Muted>{[r.source_quote ? '' : tr('today.summaryOnly'), project ? tr('today.revisitStartNote', { project: shortProject(project), text: say }) : ''].filter(Boolean).join('\n')}</Muted>
    </Page>
  );
}

export function DailySourceScreen() {
  const { t: tr } = useTranslation();
  const batch = useDaily();
  if (!batch) return <Page title={tr('today.sourceTitle')}><Empty title={tr('today.expiredItem')} /></Page>;
  const at = Date.parse(batch.source.generated_at);
  const d = new Date(at);
  const list = (title: string, rows?: string[]) =>
    rows?.length ? (
      <>
        <GroupHead>{title}</GroupHead>
        <Group>{rows.map((x, i) => <Row key={i} title={x} last={i === rows.length - 1} />)}</Group>
      </>
    ) : null;
  return (
    <Page title={tr('today.sourceTitle')}>
      <Muted>{flat(tr('today.sourceSub', { m: d.getMonth() + 1, d: d.getDate(), time: hhmm(at) }))}</Muted>
      {list(tr('today.whatRead'), [tr('today.readWindows', { n: batch.source.windows_read })])}
      {batch.source.windows_empty > 0 ? list(tr('today.emptyWindows', { m: batch.source.windows_empty }), [tr('today.emptyWindowsNote')]) : null}
      {list(tr('today.skipped'), batch.skipped_notes)}
      {/* How many times your feedback was consulted, and the "your habits" it used */}
      {list(tr('today.habitsUsed'), [...(batch.source.feedback_count ? [tr('today.feedbackUsed', { n: batch.source.feedback_count })] : []), ...(batch.habits ?? [])])}
      {/* "How much quota this time" removed: no place in the UI mentions quota */}
    </Page>
  );
}
