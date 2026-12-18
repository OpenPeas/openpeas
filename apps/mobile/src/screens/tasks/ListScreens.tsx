// The levels below the tasks page: by project (swipe left to archive), inside a project, all of the Home "Fixed" section, ignored tasks, each run of an automatic recurring task,
// and the items split off from one task (opened from "···" on the detail page).
import React, { memo, useCallback, useMemo } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { Group, GroupHead, Muted } from '../../ui/primitives';
import { Empty, ListPage, Page } from '../../ui/page';
import { useTheme } from '../../theme/ThemeProvider';
import { useStarted, useSync } from '../../sync/store.ts';
import { byDay, shortProject, shortWhen, splitDot, whenAt, clock } from '../../ui/fmt.ts';
import { inProject, markOf, projectsModel, repeatOf, rowOf, tasksModel, type DoingRow, type ProjectRow } from './model.ts';
import { groupByPc } from '../../sync/multi.ts';
import { TasksList } from './TasksScreen';
import { animateNextLayout, Chevron, PcGroupHeader } from '../../ui/kit';
import { Drop } from '../../ui/gel';
import { RowMenu } from '../../ui/native';
import { markTone, Row, styles as homeStyles } from '../pane/HomeRows';
import { SwipeRow } from './SwipeRow';
import { listed, setArchived, setHidden, useHidePending, withPending } from './hide.ts';
import { splitChildren, type SplitFrom } from './split.ts';
import { useTaskLines } from './taskLines.ts';

const nothing = () => {};

/** One project per row: name, how many items inside need you and are in progress (the ones needing you in orange), and the time of the last activity. Swipe left or long-press to archive. */
function ProjectLine({ r, now, last, onOpen, onArchive }: { r: ProjectRow; now: number; last: boolean; onOpen: () => void; onArchive: (on: boolean) => void }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const rest = r.doing ? tr('tasks.pDoing', { n: r.doing }) : r.stuck ? '' : r.onlyChat ? tr('tasks.pOnlyChat') : r.merged ? tr('tasks.pMerged', { n: r.merged }) : '';
  const line = (
    <Pressable accessibilityRole="button" onPress={onOpen} onLongPress={nothing} delayLongPress={400} style={({ pressed }) => [styles.row, pressed ? { backgroundColor: t.secondary } : null]}>
      <RowMenu
        items={[{ id: 'open', title: tr('home.btnOpen'), symbol: 'arrow.up.forward.app' }, r.archived ? { id: 'back', feel: 'done' as const, title: tr('tasks.unhide'), symbol: 'tray.and.arrow.up' } : { id: 'archive', title: tr('tasks.archiveShort'), symbol: 'archivebox' }]}
        corner={0}
        onPick={(id) => (id === 'open' ? onOpen() : onArchive(id === 'archive'))}
      />
      <View pointerEvents="none" style={styles.mid}>
        <Text numberOfLines={2} style={{ color: t.text, fontSize: 17, lineHeight: 22, fontWeight: '600' }}>{shortProject(r.name)}</Text>
        {r.stuck || rest ? (
          <Text style={{ color: t.textSub, fontSize: 15, lineHeight: 20 }}>
            {r.stuck ? <Text style={{ color: t.accentText, fontWeight: '600' }}>{tr('tasks.pStuck', { n: r.stuck })}</Text> : null}
            {r.stuck && rest ? '  ' : null}
            {rest}
          </Text>
        ) : null}
      </View>
      {r.archived ? (
        <Drop label={tr('home.btnBack')} feel="done" onPress={() => onArchive(false)} hitSlop={8} />
      ) : (
        <View pointerEvents="none" style={styles.side}>
          <Text style={{ color: t.textSub, fontSize: 14, fontVariant: ['tabular-nums'] }}>{whenAt(r.last, now, tr)}</Text>
          <Chevron />
        </View>
      )}
    </Pressable>
  );
  return (
    <>
      {r.archived ? line : <SwipeRow flat label={tr('tasks.archiveShort')} onAction={() => onArchive(true)}>{line}</SwipeRow>}
      {last ? null : <View style={[styles.sep, { backgroundColor: t.separator }]} />}
    </>
  );
}

export function ProjectsScreen({ navigation }: { navigation: any }) {
  const { t: tr } = useTranslation();
  const s = useSync();
  const minuteNow = Math.floor(Date.now() / 60_000) * 60_000;
  const hideVer = useHidePending();
  // hideVer: the archive and ignore just tapped are recorded in hide.ts; recompute when it changes
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const m = useMemo(() => projectsModel(withPending(s.ledger?.tasks ?? []), minuteNow, s.ledger?.projects ?? [], s.ledger?.cards ?? []), [s.ledger, minuteNow, hideVer]);
  const archive = (r: ProjectRow, on: boolean) => {
    animateNextLayout();
    setArchived(r.pc, r.name, on);
  };
  // Two or more computers connected: within each group, group again by computer, with a header "{computer name} online / offline"; the same project on two computers counts as one row each (TaskPM)
  const group = (title: string, rows: ProjectRow[]) =>
    rows.length ? (
      <>
        <GroupHead>{title}</GroupHead>
        {groupByPc(rows, s.computers).map((g) => (
          <React.Fragment key={g.pc || 'one'}>
            {g.label ? <PcGroupHeader kind="status" label={g.label} online={g.online} noLink={g.noLink} /> : null}
            <Group>
              {g.rows.map((r, i) => (
                <ProjectLine key={r.id} r={r} now={minuteNow} last={i === g.rows.length - 1} onOpen={() => navigation.navigate('Project', { project: r.name, pc: r.pc || undefined })} onArchive={(on) => archive(r, on)} />
              ))}
            </Group>
          </React.Fragment>
        ))}
      </>
    ) : null;
  return (
    <Page title={tr('tasks.byProject')}>
      {s.ledger && !m.recent.length && !m.idle.length && !m.archived.length ? <Empty title={tr('tasks.emptyTitle')} body={tr('tasks.emptyBody')} /> : null}
      {group(tr('tasks.pRecent'), m.recent)}
      {group(tr('tasks.pIdle'), m.idle)}
      {group(tr('tasks.pArchived'), m.archived)}
      {m.archived.length ? <Muted>{tr('tasks.archiveNote')}</Muted> : m.recent.length || m.idle.length ? <Muted>{tr('tasks.byProjectNote')}</Muted> : null}
    </Page>
  );
}

export function ProjectScreen({ navigation, route }: { navigation: any; route: any }) {
  const { t: tr } = useTranslation();
  return <TasksList navigation={navigation} project={route.params?.project} pc={route.params?.pc} onOpen={(id) => navigation.navigate('TaskDetail', { id, from: route.params?.project ?? tr('tasks.byProject') })} />;
}

/** "All" on the right of the Home "Fixed" section: those not yet merged, awaiting release, or awaiting verification, with the most recently fixed on top. */
export function StuckScreen({ navigation }: { navigation: any }) {
  const { t: tr } = useTranslation();
  return <TasksList navigation={navigation} only="stuck" onOpen={(id) => navigation.navigate('TaskDetail', { id, from: tr('tab.pane') })} />;
}

/** One ignored item: the same kind of card as the tasks page, with "Put back in list" on the right */
const HiddenRow = memo(function HiddenRow({ r, started, bare, now, onOpen, onBack, from }: { r: DoingRow; started?: string | null; bare: boolean; now: number; onOpen: (id: string) => void; onBack: (id: string) => void; /** Split off: under the task name, "Split from 'X'" */ from?: SplitFrom }) {
  const { t: tr } = useTranslation();
  const t = useTheme();
  const [tag, sub] = splitDot(r.status);
  return (
    <Row
      project={bare ? undefined : r.project}
      pc={bare ? undefined : r.pcLabel}
      title={r.name}
      time={shortWhen(useStarted(r.id, started), now, tr)}
      mark={markOf(r.dot) ?? null}
      tag={tag}
      // The tap and the status text share one color: the status text is colored as on the tasks page
      tagColor={markTone(t, markOf(r.dot))}
      sub={sub}
      onPress={() => onOpen(r.id)}
      menu={[{ id: 'open', title: tr('home.btnOpen'), symbol: 'arrow.up.forward.app' }, { id: 'back', feel: 'done' as const, title: tr('tasks.unhide'), symbol: 'eye' }]}
      onMenu={(id) => (id === 'back' ? onBack(r.id) : onOpen(r.id))}
      from={from}
      action={<Drop label={tr('home.btnBack')} feel="done" onPress={() => onBack(r.id)} hitSlop={{ top: 8, bottom: 8, left: 8, right: 14 }} />}
    />
  );
});

/**
 * Ignored tasks (only removed from the list): ones ignored by swipe-left, on the card, or in the task detail all land here, one card each, with "Put back in list" on the right.
 * They are just not shown in the list and keep running on the computer; if there is something new for you to decide, or something new said in the window, the computer puts them back in the list by itself.
 */
export function HiddenTasksScreen({ navigation, route }: { navigation: any; route: any }) {
  const { t: tr } = useTranslation();
  const s = useSync();
  const now = Date.now();
  const project: string | undefined = route.params?.project;
  const pc: string | undefined = route.params?.pc;
  const minute = Math.floor(now / 60_000);
  const hideVer = useHidePending();
  const rows = useMemo(
    () => tasksModel((project ? inProject(withPending(s.ledger?.tasks ?? []), project, pc) : listed(withPending(s.ledger?.tasks ?? []))).filter((x) => x.hidden), s.ledger?.cards ?? [], now, tr).hidden,
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [s.ledger, project, pc, minute, tr, hideVer],
  );
  const started = useMemo(() => new Map((s.ledger?.tasks ?? []).map((x) => [x.id, x.started_at])), [s.ledger?.tasks]);
  const parents = useTaskLines(s.ledger?.tasks);
  const title = tr('tasks.hiddenTitle');
  const open = useCallback((id: string) => navigation.navigate('TaskDetail', { id, from: title }), [navigation, title]);
  const back = useCallback((id: string) => (animateNextLayout(), setHidden(id, false)), []);
  return (
    <ListPage
      title={title}
      sub={project ? shortProject(project) : undefined}
      data={rows}
      keyOf={(r) => r.id}
      row={(r) => <HiddenRow r={r} started={started.get(r.id)} bare={!!project} now={minute * 60_000} onOpen={open} onBack={back} from={parents.get(r.id)} />}
      head={rows.length ? <Muted>{tr('tasks.hiddenNote')}</Muted> : undefined}
      empty={<Empty title={tr('tasks.hiddenEmpty')} />}
    />
  );
}

/**
 * Every run of the same automatically recurring item, most recent on top (the same one is folded into one line, tap to open each run).
 * One card per day, one row per run: when it ran, how it is now, how much it cost; one item can run over six hundred times a week, and one card per run could never be scrolled through.
 */
export function RepeatTasksScreen({ navigation, route }: { navigation: any; route: any }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const s = useSync();
  const now = Date.now();
  const minute = Math.floor(now / 60_000);
  const r = useMemo(
    () => (s.ledger ? repeatOf(s.ledger.tasks, s.ledger.cards, route.params?.repeat, now, tr) : undefined),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [s.ledger, minute, tr, route.params?.repeat],
  );
  const title = r?.row.name ?? '';
  const days = useMemo(
    () =>
      byDay((r?.runs ?? []).map((x) => rowOf(x, s.ledger?.cards ?? [], now, tr).row).filter((x): x is DoingRow => !!x), (x) => x.at, now, tr).flatMap((d) =>
        d.items.map(({ it }, i) => ({ x: it, day: i ? undefined : d.title, last: i === d.items.length - 1 })),
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [r, minute, tr],
  );
  return (
    <ListPage
      title={title}
      sub={[shortProject(r?.row.project), r?.row.pcLabel].filter(Boolean).join('  ') || undefined}
      gap={0}
      data={days}
      keyOf={(d) => d.x.id}
      empty={<Empty title={tr('tasks.nothingListed')} />}
      row={({ x, day, last }) => (
        <View>
          {day ? <View style={{ paddingBottom: 12 }}><GroupHead>{day}</GroupHead></View> : null}
          <View style={[{ backgroundColor: t.card }, day ? styles.first : null, last ? styles.end : null]}>
            <Pressable accessibilityRole="button" onPress={() => navigation.navigate('TaskDetail', { id: x.id, from: title })} style={({ pressed }) => [styles.run, pressed ? { opacity: 0.5 } : null]}>
              <Text style={{ color: t.text, fontSize: 17, fontWeight: '600', fontVariant: ['tabular-nums'] }}>{clock(x.at)}</Text>
              <Text numberOfLines={1} style={{ flex: 1, color: t.textSub, fontSize: 15 }}>{splitDot(x.status)[0]}</Text>
              {x.usage ? <Text numberOfLines={1} style={[homeStyles.round, { color: t.textBody, fontSize: 15, fontWeight: '600' }]}>{x.usage.usd ?? x.usage.usage}</Text> : null}
              <Chevron />
            </Pressable>
            {last ? null : <View style={[styles.sep, { backgroundColor: t.separator }]} />}
          </View>
        </View>
      )}
    />
  );
}

/**
 * The items split off from here: opened from "N split off from here" in "···" on the detail page.
 * The same kind of card as the tasks page, one per item: the task name and the sentence on how it is now; the one that most recently started work is on top, and tapping goes into that item.
 */
export function SplitTasksScreen({ navigation, route }: { navigation: any; route: any }) {
  const { t: tr } = useTranslation();
  const t = useTheme();
  const s = useSync();
  const now = Date.now();
  const minute = Math.floor(now / 60_000);
  const id: string = route.params?.id ?? '';
  const rows = useMemo(
    () => splitChildren(id, s.ledger?.tasks ?? []).map((x) => ({ x, r: rowOf(x, s.ledger?.cards ?? [], now, tr) })),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [s.ledger, id, minute, tr],
  );
  const title = tr('split.many', { n: rows.length });
  const open = useCallback((tid: string) => (navigation.push ? navigation.push('TaskDetail', { id: tid, from: title }) : navigation.navigate('TaskDetail', { id: tid, from: title })), [navigation, title]);
  return (
    <ListPage
      title={title}
      sub={route.params?.name || undefined}
      data={rows}
      keyOf={(d) => d.x.id}
      row={({ x, r }) => {
        // How it is now: for ones needing you, write that sentence (not yet merged, awaiting release...), otherwise write the status as on the tasks page
        const [tag, sub] = r.card ? [r.card.label, undefined] : splitDot(r.row?.status ?? '');
        return <Row project={r.row?.project ?? r.card?.project ?? x.project} pc={x.pc_label} title={r.row?.name ?? r.card?.name ?? x.name} time={shortWhen(x.started_at, now, tr)} mark={(r.row && markOf(r.row.dot)) ?? null} tag={tag} tagColor={markTone(t, r.row && markOf(r.row.dot))} sub={sub} onPress={() => open(x.id)} />;
      }}
      empty={<Empty title={tr('split.none')} />}
    />
  );
}

const styles = StyleSheet.create({
  row: { minHeight: 64, flexDirection: 'row', alignItems: 'center', gap: 10, paddingLeft: 18, paddingRight: 16, paddingVertical: 12 },
  mid: { flex: 1, minWidth: 0, gap: 2 },
  side: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  sep: { height: StyleSheet.hairlineWidth, marginLeft: 18 },
  run: { minHeight: 50, flexDirection: 'row', alignItems: 'center', gap: 12, paddingLeft: 18, paddingRight: 16, paddingVertical: 10 },
  first: { borderTopLeftRadius: 24, borderTopRightRadius: 24, borderCurve: 'continuous', overflow: 'hidden' },
  end: { borderBottomLeftRadius: 24, borderBottomRightRadius: 24, borderCurve: 'continuous', overflow: 'hidden', marginBottom: 12 },
});
