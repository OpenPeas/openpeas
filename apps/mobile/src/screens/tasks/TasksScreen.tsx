// Tasks: one column for the whole page, the most recent activity on top (TaskS1/S2, TaskE1/E2).
// Data comes from the computer's ledger; when not connected to a computer it shows "Not connected to a computer yet", the same as Pane.
import { isMerged, notePressed } from './mergeLinger.ts';
import React, { memo, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { useFocusEffect, useIsFocused } from '@react-navigation/native';
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { animateNextLayout, animateRemove, PillButton, UNDO_MS } from '../../ui/kit';
import { haptic } from '../../ui/native';
import { Empty } from '../../ui/page';
import { Group, Muted, Row as Line } from '../../ui/primitives';
import { BAR_H, TopBar } from '../../ui/TopBar';
import { pcOf } from '../../sync/multi.ts';
import { ConnBanner, ConnWait } from '../../ui/Conn';
import { useTheme } from '../../theme/ThemeProvider';
import { space } from '../../theme/tokens';
import { sync, syncSnapshot, useSendStatus, useSendPhase, useSyncSeen, computerOf, useStarted } from '../../sync/store.ts';
import { inProject, markOf, mergeResult, mergeSend, tasksPage, turnAt, withHeads, type DoingRow, type RepeatRow, type StuckCard, type TaskRow, type UsageLine } from './model.ts';
import { hhmm } from '../pane/model.ts';
import { LEFT_COLUMN, paneNav, pickDetail, useWide } from '../../ui/layout.ts';
import { WideEmpty } from '../pane/PaneScreen';
import { TaskDetailScreen } from '../task/TaskDetailScreen';
import { usePairing } from '../../pairing/store.ts';
import { ConnectGuide } from '../pairing/ConnectComputerScreen';
import { SwipeRow, type SwipeMore } from './SwipeRow';
import { SwipeScroll } from '../../ui/swipeScroll';
import { useKeepPlace } from '../../ui/keepPlace';
import { Drop } from '../../ui/gel';
import { Sym } from '../../ui/native';
import { flat, shortProject, shortWhen, splitDot } from '../../ui/fmt.ts';
import { MenuButton } from '../../ui/menu';
import { Dial, dialColor, LaterBar, Row, RowButton, rowCard, rowMenu, styles as homeStyles, UsageDock } from '../pane/HomeRows';
import { runLine } from '../pane/home.ts';
import type { Task } from '../../sync/ledger.ts';
import { listed, setArchived, setHidden, setPinned, setSeen, useHidePending, withPending } from './hide.ts';
import { type SplitFrom } from './split.ts';
import { useTaskLines } from './taskLines.ts';

// How the tasks page is sorted: by time (the original single column) or by status; when "All" of Home "has new result" is tapped through, it first switches to by status.
// Remembered here: switching to another tab and coming back keeps what was chosen; reopening the App returns to by time
let tasksBy: 'time' | 'state' = 'time';
const byListeners = new Set<() => void>();
export function showTasksBy(by: 'time' | 'state') {
  if (tasksBy === by) return;
  tasksBy = by;
  byListeners.forEach((l) => l());
}
const useTasksBy = () => useSyncExternalStore((l) => (byListeners.add(l), () => void byListeners.delete(l)), () => tasksBy);
const nothing = () => {};
const NO_ROWS: TaskRow[] = [];

/** How many items to list first; "See {N} more" lists this many more each time (some computers have over 800 tasks, so not all can be drawn at once) */
const PAGE = 30;

export function TasksScreen({ navigation }: { navigation: any }) {
  const wide = useWide();
  const wideInsets = useSafeAreaInsets();
  const [selected, setSelected] = useState<string | null>(null);
  const t0 = useTheme();
  const { t: trTop } = useTranslation();
  const ledger = useSyncSeen(useIsFocused()).ledger;
  useHidePending(); // ones just ignored no longer count immediately
  const { links } = usePairing();
  // Not connected to a computer (still four tabs when not connected): the tasks are all on the computer, so this page only shows the same guidance block as Home
  if (links.length === 0) {
    return (
      <SwipeScroll contentInsetAdjustmentBehavior="never" style={{ backgroundColor: t0.grouped }} contentContainerStyle={{ paddingHorizontal: 16, paddingTop: wideInsets.top + 28, paddingBottom: 32 }}>
        <ConnectGuide onScan={() => navigation.navigate('ScanCode', { from: trTop('tab.tasks') })} />
      </SwipeScroll>
    );
  }
  if (wide) {
    // Wide screen: left column list + right column detail
    const open = (id: string) => setSelected(id);
    // If none has been tapped yet, open the one most worth looking at
    const shown = pickDetail(selected, ledger?.cards ?? [], withPending(ledger?.tasks ?? []));
    return (
      <View style={{ flex: 1, flexDirection: 'row', backgroundColor: t0.grouped, paddingLeft: wideInsets.left, paddingRight: wideInsets.right }}>
        <View style={{ width: LEFT_COLUMN, borderRightWidth: StyleSheet.hairlineWidth, borderRightColor: t0.separator }}>
          <TasksList navigation={navigation} onOpen={open} selected={shown} />
        </View>
        <View style={{ flex: 1 }}>{shown ? <TaskDetailScreen key={shown} route={{ params: { id: shown, auto: shown !== selected } }} navigation={paneNav(navigation, open)} /> : <WideEmpty />}</View>
      </View>
    );
  }
  return <TasksList navigation={navigation} onOpen={(id) => navigation.navigate('TaskDetail', { id, from: trTop('tab.tasks') })} />;
}

// For one just tapped "I verified it": the item moves to Merged, leaving a grey bar "Verified · Undo" in its place, which stays 4 seconds, fades out, then folds away smoothly
// (before, it folded only on leaving the page). It also folds as before on leaving the page
const justVerified = new Map<string, string>();
let jvVer = 0;
const jvListeners = new Set<() => void>();
const jvEmit = () => ((jvVer += 1), jvListeners.forEach((l) => l()));
function useJustVerified() {
  useSyncExternalStore((l) => (jvListeners.add(l), () => void jvListeners.delete(l)), () => jvVer);
  return justVerified;
}

/** The searched text is marked on a light orange background (TaskS1). */
export function Highlight({ text, q, style, lines }: { text: string; q: string; style: any; lines?: number }) {
  const t = useTheme();
  const s = q.trim().toLowerCase();
  const i = s ? text.toLowerCase().indexOf(s) : -1;
  if (i < 0) return <Text style={style} numberOfLines={lines}>{text}</Text>;
  return (
    <Text style={style} numberOfLines={lines}>
      {text.slice(0, i)}
      <Text style={{ backgroundColor: t.highlight }}>{text.slice(i, i + s.length)}</Text>
      {text.slice(i + s.length)}
    </Text>
  );
}

/**
 * One column of tasks: shared by the tasks page, inside a project (project), and Home "Fixed, one step left for you" "View all" (only='stuck').
 * The most recent activity on top; ignored ones and ones in archived projects are not listed (search and inside a project still list archived ones).
 */
export function TasksList({ navigation, onOpen, selected, project, pc, only }: { navigation: any; onOpen: (id: string) => void; selected?: string | null; project?: string; pc?: string; only?: 'stuck' }) {
  const insets = useSafeAreaInsets();
  const t = useTheme();
  const { t: tr } = useTranslation();
  const scrollRef = useRef<ScrollView>(null);
  // When this page is not being looked at (on another tab, or tapped into a detail) follow more slowly, so it does not compete with the page you tapped
  const s = useSyncSeen(useIsFocused());
  const [searching, setSearching] = useState(false);
  const [q, setQ] = useState('');
  const [limit, setLimit] = useState(PAGE);
  const now = Date.now();
  const qq = searching ? q : '';
  const searchingQ = !!qq.trim();
  // Swipe left to ignore: it is removed as soon as tapped, without waiting for the computer to reply (hide.ts)
  const hideVer = useHidePending();
  // Inside a project, and the "one step left for you" page, sorted by time only
  const picked = useTasksBy();
  const by = project || only ? 'time' : picked;
  // hideVer: the ignore and archive just tapped are recorded in hide.ts; recompute when it changes
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const tasks = useMemo(() => withPending(project ? inProject(s.ledger?.tasks ?? [], project, pc) : (s.ledger?.tasks ?? [])), [s.ledger?.tasks, project, pc, hideVer]);
  const verified = useJustVerified();
  // For one just tapped "I verified it": leave a grey bar at the original position; one that no longer needs your action is also kept on the "one step left for you" page (verified).
  // Only build text for the few dozen shown (building for all 900 tasks takes a second or two on a phone)
  const m = useMemo(
    () => (s.ledger ? tasksPage(project || searchingQ ? tasks : listed(tasks), s.ledger.cards, now, tr, { q: qq, only, keep: verified, limit, by }) : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [tasks, s.ledger?.cards, qq, searchingQ, Math.floor(now / 60_000), tr, project, only, limit, jvVer, by],
  );
  const archived = !!project && tasks.some((x) => x.archived);
  // "+ New task" inside a project (TaskP2): the project is already chosen
  const projectId = project ? s.ledger?.projects?.find((p) => p.name === project && (!pc || pcOf(p.id) === pc))?.id : undefined;
  const projectPc = project && pc && s.computers.length > 1 ? s.computers.find((c) => c.pc === pc) : undefined;
  useFocusEffect(
    useCallback(
      () => () => {
        justVerified.clear();
        jvEmit();
      },
      [],
    ),
  );
  const rows = m?.rows ?? NO_ROWS;
  const byId = useMemo(() => new Map(tasks.map((x) => [x.id, x])), [tasks]);
  // The item that was split off: a line under the task name "Split from 'X'" (does not go to the parent when tapped); still one card per item, sorted by time, with no indentation or grouping.
  // The parent can be found even if it is in another project, ignored, or archived, so search over all tasks
  const parents = useTaskLines(s.ledger?.tasks);
  const minuteNow = Math.floor(now / 60_000) * 60_000;
  // Small headings in between: by time they are "Pinned", "Today", "Yesterday", "Earlier", by status they are "Needs you", "Has new result", "Running", "Other";
  // search results and the "one step left for you" page have no sections
  const headed = useMemo(() => (searchingQ || only ? rows.map((r) => ({ r, head: undefined as string | undefined })) : withHeads(rows, minuteNow, by, tr)), [rows, searchingQ, only, minuteNow, by, tr]);
  const left = m?.left ?? 0;
  const hiddenN = m && !searchingQ && !only ? m.hidden : 0;
  // Every card gets the same set of functions: if the card's content is unchanged, this card is not redrawn
  const go = useRef({ onOpen, navigation });
  go.current = { onOpen, navigation };
  const acts = useMemo(
    () => ({
      open: (id: string) => go.current.onOpen(id),
      repeat: (key: string) => go.current.navigation.navigate('RepeatTasks', { repeat: key }),
      hide: (id: string) => {
        animateNextLayout();
        setHidden(id, true);
      },
      // Pin, unpin: move it to the top section at once, then tell the computer
      pin: (id: string, on: boolean) => {
        animateNextLayout();
        setPinned(id, on);
      },
      seen: (id: string) => setSeen(id),
      release: (id: string) => {
        const rc = syncSnapshot().ledger?.cards.find((x) => x.kind === 'release' && x.task_id === id);
        if (rc) go.current.navigation.navigate('Release', { cardId: rc.id });
        else go.current.onOpen(id);
      },
    }),
    [],
  );

  const keep = useKeepPlace(scrollRef, { top: insets.top + (project || only ? BAR_H : 0), nearTop: 40 });
  const wrap = [styles.wrap, project || only ? { paddingTop: insets.top + BAR_H + 8, paddingBottom: 32 + insets.bottom } : { paddingTop: insets.top + 8 }];
  // Nothing in hand yet: the same rule as Home, no grey placeholder cards, one line in the middle saying which step it has reached; once content arrives the whole page switches to the real list.
  // Only concerns the "Tasks" tab page; pages reached from a project or a section have a back bar and go on below as before (they can only be tapped into once there is content)
  if ((!s.configured || !s.ledger) && !project && !only) return <ConnWait s={{ ...s, loaded: false }} hint={tr('tasks.waitHint')} top={insets.top + 2} body={tr('tasks.offlineNote')} />;
  const empty = s.ledger && s.ledger.tasks.length === 0;

  return (
    <View style={{ flex: 1, backgroundColor: t.grouped }}>
    {/* When items above are added or removed, the part being looked at does not move and always stays inside the content (same as Home, managed by itself, see keepPlace.ts) */}
    <SwipeScroll
      ref={scrollRef}
      keyboardShouldPersistTaps="handled"
      contentContainerStyle={wrap}
      scrollEventThrottle={32}
      onScroll={keep.onScroll}
      onLayout={keep.onLayout}
      onContentSizeChange={keep.onContentSizeChange}
    >
      {searching ? (
        <View style={styles.searchRow}>
          <View style={[styles.search, { backgroundColor: t.card }]}>
            <Sym name="magnifyingglass" else="search" size={16} color={t.textSub} />
            <TextInput
              autoFocus
              value={q}
              onChangeText={setQ}
              placeholder={tr('tasks.search')}
              placeholderTextColor={t.textSub}
              accessibilityLabel={tr('tasks.search')}
              returnKeyType="search"
              style={{ flex: 1, color: t.text, fontSize: 17, paddingVertical: 0 }}
            />
            {q ? (
              <Pressable accessibilityRole="button" accessibilityLabel={tr('common.close')} onPress={() => setQ('')} hitSlop={14}>
                <Sym name="xmark.circle.fill" else="closeSmall" size={17} color={t.textFaint} />
              </Pressable>
            ) : null}
          </View>
          <Drop height={44} label={tr('tasks.cancel')} onPress={() => (setSearching(false), setQ(''))} />
        </View>
      ) : project ? (
        // New task (project already chosen), and this project's auto-approve rules (the rules entry is on the project tasks page): two buttons in a row, with tasks right below
        <View style={styles.acts}>
          <Drop warm height={40} label={tr('pane.newTask')} onPress={() => navigation.navigate('NewTask', projectId ? { projectId } : undefined)} />
          {projectId ? <Drop height={40} label={tr('rules.title')} onPress={() => navigation.navigate('Rules', { project, projectId })} /> : null}
        </View>
      ) : only ? null : (
        // The title is as large as Home's section titles; search and by-project are on the right in the same row, glass like the system toolbar buttons
        <View style={styles.titleRow}>
          <Text accessibilityRole="header" style={[homeStyles.headText, { color: t.text }]}>{tr('tasks.title')}</Text>
          {!empty ? (
            <View style={{ flexDirection: 'row', gap: 8 }}>
              <Drop height={40} say={tr('tasks.search')} onPress={() => setSearching(true)} style={{ width: 40 }} icon={<Sym name="magnifyingglass" else="search" size={17} color={t.text} />} />
              {/* Sorting collapses into one button: tapping brings up a system menu, by time, by project, by status; the button says which one is current */}
              <MenuButton
            feel="pick"
                say={`${tr('tasks.viewSay')} ${tr(by === 'state' ? 'tasks.byState' : 'tasks.byTime')}`}
                items={[
                  { id: 'time', title: tr('tasks.byTime'), symbol: 'clock', on: by === 'time' },
                  { id: 'project', title: tr('tasks.byProject'), symbol: 'folder' },
                  { id: 'state', title: tr('tasks.byState'), symbol: 'circle.fill', on: by === 'state' },
                ]}
                onPick={(id) => (id === 'project' ? navigation.navigate('Projects') : (animateNextLayout(), showTasksBy(id === 'state' ? 'state' : 'time')))}
              >
                {/* A small up-down arrow in front: it shows that tapping brings up a menu and does not go to another page */}
                <Drop height={40} label={tr(by === 'state' ? 'tasks.byState' : 'tasks.byTime')} onPress={nothing} icon={<Sym name="chevron.up.chevron.down" else="chevronDownSmall" size={11} color={t.textSub} />} />
              </MenuButton>
            </View>
          ) : null}
        </View>
      )}

      <ConnBanner s={{ ...s, loaded: !!s.ledger }} body={tr('tasks.offlineNote')} />

      {!m ? null : empty ? (
        <Empty title={tr('tasks.emptyTitle')} body={tr('tasks.emptyBody')}>
          <PillButton kind="primary" label={tr('pane.newTask')} onPress={() => navigation.navigate('NewTask')} />
        </Empty>
      ) : searching && q.trim() && m.total === 0 ? (
        <Empty title={tr('tasks.notFound', { q: q.trim() })} body={tr('tasks.notFoundNote')} />
      ) : (
        <>
          {searching && q.trim() ? <Muted>{tr('tasks.searchNote')}</Muted> : null}

          {archived ? (
            <View style={[rowCard(t), styles.bar]}>
              <Text style={{ color: t.textSub, fontSize: 15, lineHeight: 20, flex: 1 }}>{tr('tasks.archivedHere')}</Text>
              <Drop label={tr('tasks.unhide')} feel="done" onPress={() => setArchived(pc ?? pcOf(tasks[0]?.id ?? ''), project!, false)} />
            </View>
          ) : null}

          {/* One card per item with space between cards (before, several rows in one card made the divisions unclear) */}
          {headed.map(({ r, head }) => (
            <React.Fragment key={r.id}>
              {head ? <Text accessibilityRole="header" style={[styles.dayHead, { color: t.textSub }]}>{head}</Text> : null}
              {verified.has(r.id) && !r.card ? (
                <View style={[rowCard(t), styles.bar]}>
                  <Text numberOfLines={2} style={{ color: t.textSub, flex: 1, fontSize: 15, lineHeight: 20 }}>{`${tr('tasks.verifiedDone')}  ${verified.get(r.id)}`}</Text>
                  <Drop
                    label={tr('today.undo')}
                    onPress={() => {
                      sync.verify(r.id, true);
                      justVerified.delete(r.id);
                      jvEmit();
                    }}
                  />
                </View>
              ) : (
                <TaskListRow r={r} task={byId.get(r.id)} pc={computerOf(s, r.id)} now={minuteNow} acts={acts} bare={!!project} q={qq} selected={selected === r.id} from={parents.get(r.id)} onLayout={keep.mark(r.id)} latest={by === 'time'} />
              )}
            </React.Fragment>
          ))}
            {left > 0 ? <LaterBar open={false} text={`${tr('tasks.showMore', { n: Math.min(PAGE, left) })}  ${tr('tasks.older', { n: left })}`} onPress={() => setLimit((n) => n + PAGE)} /> : null}
            {hiddenN > 0 ? <LaterBar go open={false} text={tr('tasks.hiddenRow', { n: hiddenN })} onPress={() => navigation.navigate('HiddenTasks', { project, pc })} /> : null}
          {rows.length === 0 && !searchingQ ? <Empty title={tr(only ? 'tasks.stuckEmpty' : 'tasks.nothingListed')} /> : null}

          {/* Archive: the whole project is removed from the tasks page and keeps running on the computer */}
          {project && !archived && !searchingQ ? (
            <>
              <Group style={{ marginTop: 20 }}>
                <Line
                  action
                  last
                  title={tr('tasks.archive')}
                  onPress={() => {
                    setArchived(pc ?? pcOf(tasks[0]?.id ?? ''), project, true);
                    navigation.goBack();
                  }}
                />
              </Group>
              <Muted>{tr('tasks.archiveNote')}</Muted>
            </>
          ) : null}
        </>
      )}
    </SwipeScroll>
    {project || only ? (
      <TopBar
        top={insets.top}
        title={project ? shortProject(project) : tr(rows.every((r) => !r.card || r.card.kind === 'waitMerge') ? 'home.toMerge' : 'tasks.stuck')}
        // Two or more computers connected: under the project name write which computer it is on (TaskPM tapped through)
        sub={projectPc ? [projectPc.label, tr(projectPc.online ? 'computers.online' : projectPc.noLink ? 'computers.notLinked' : 'computers.offlineJust')].join('  ') : undefined}
        onBack={() => navigation.goBack()}
      />
    ) : (
      // Only the status bar strip of background color stays on top: text scrolling up fades out under it ("+ New task" is only on Home)
      <UsageDock top={insets.top} rows={0}><View /></UsageDock>
    )}
    </View>
  );
}

/** The two things a task row needs to know about the computer: whether it is online, and when it was last online if offline.
 *  Content that has not been updated yet (just connected, the computer has not finished filling in what is missing, asOf) is also treated as not yet able to tell whether it is moving: the dot does not flash, the ring does not light, and "thinking of the next step" is not shown */
export const seen = (c: { online: boolean; lastSeen: number; connecting?: boolean; unsure?: boolean; asOf?: number; quiet?: boolean } | undefined) => ({ online: (c?.online ?? false) && (c?.asOf === undefined || !!c?.quiet), offlineSince: c && !c.online && !c.connecting && !c.unsure ? c.lastSeen : 0 });

/** Whether this item is running now: it redraws only when this one thing changes. */
const busyNow = (id: string) => syncSnapshot().ledger?.tasks.some((x) => x.id === id && x.busy) ?? false;

/** After merge is tapped and the window has accepted it, tapping again is blocked for at least this long (it takes a few seconds to get moving) */
const TOOK_MS = 20_000;
/** After the window has accepted it and this long has passed, and it is no longer busy and this item is still in "Waiting for you to merge": treat it as stopped without merging (git status is read only every so often, so leave plenty of time) */
const STOPPED_MS = 45_000;

/**
 * The whole process after merge is tapped (before, the button stayed faded and a line of text appeared below, and it was hard to tell whether it was merging or stuck):
 * on tap the button turns on the spot into a green check of the same size with a light haptic, and the third line says "Merging into {main}"; once merged the item is gone from the list, and it is kept a second and a half to say "Merged into {main}" and then folded away
 * (mergeLinger); if the window finished this round without merging, orange text says so and the button changes back to "Merge again". Not delivered, expired, or handled first on the computer keep the original wording. Shared by the tasks page cards and the Home rows.
 */
function useMerge(c: StuckCard, online: boolean) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const [msgId, setMsgId] = useState<string | null>(null);
  const [sentAt, setSentAt] = useState(0);
  const [tick, setTick] = useState(0);
  const st = useSendStatus(msgId);
  // After 5 seconds with no acknowledgement write "Still sending"; it counts as not delivered only when the connection drops or 30 seconds pass with no acknowledgement
  const phase = useSendPhase(msgId, sentAt, c.id);
  useEffect(() => {
    if (!msgId) return;
    const timer = setInterval(() => setTick((x) => x + 1), 500);
    return () => clearInterval(timer);
  }, [msgId]);
  void tick;
  const main = c.action?.main ?? 'main';
  const merging = { text: tr('pane.mergingTo', { main }), color: t.greenText };
  const label = c.action?.label ?? '';
  let again = false;
  let feedback: { text: string; color: string } | null = null;
  let locked = false;
  let done = false;
  const busy = !!msgId && busyNow(c.id); // only need to look once tapped; after tapping this card checks by itself every half second
  // A reply to a card returns applied and a message to the window returns delivered; both count as accepted by the window
  const got = st?.kind === 'acked' || (st?.kind === 'done' && mergeResult(st.result.outcome) === 'took');
  if (isMerged(c.id)) {
    feedback = { text: tr('pane.mergedTo', { main }), color: t.greenText };
    done = locked = true;
  } else if (msgId && st) {
    if (got) {
      const stopped = !busy && Date.now() - sentAt >= Math.max(TOOK_MS, STOPPED_MS);
      if (stopped) {
        feedback = { text: tr('pane.mergeStopped'), color: t.accentText };
        again = true;
      } else {
        feedback = merging;
        done = locked = true;
      }
    } else if (st.kind === 'done') {
      // For ones that did not succeed write the reason the computer gave and leave the button tappable again; for ones already handled elsewhere or where the window cannot be called back write grey text
      const r = mergeResult(st.result.outcome);
      feedback =
        r === 'handled'
          ? { text: tr('today.handledOnPc'), color: t.textSub }
          : r === 'expired'
            ? { text: tr('pane.expired'), color: t.textSub }
            : { text: tr(`task.say.${st.result.outcome}`, { defaultValue: st.result.message ?? st.result.outcome }), color: t.redText };
    } else if (st.kind === 'expired') {
      feedback = { text: tr('pane.expired'), color: t.textSub };
      locked = true;
    } else if (phase === 'failed') {
      feedback = { text: tr('pane.failed'), color: t.redText };
    } else if (!online || phase === 'queued') {
      feedback = { text: tr('pane.queued', { choice: label }), color: t.textSub };
      done = locked = true;
    } else if (phase === 'slow') {
      feedback = { text: tr('pane.slow', { choice: label }), color: t.textSub };
      done = locked = true;
    } else {
      // On tap, on the spot: the button turns into a green check and says "Merging into main"
      feedback = merging;
      done = locked = true;
    }
  }
  const press = () => {
    if (!c.action) return;
    haptic('big');
    animateNextLayout();
    notePressed(c);
    if (msgId && st?.kind === 'sending') sync.resendNow(msgId);
    else {
      // Merging works even when the window is closed: the computer calls it back in the background and then merges (model.ts mergeSend)
      const how = mergeSend(c.action);
      setMsgId('card' in how ? sync.answer(how.card, 'merge') : sync.say(c.id, how.say, { resume: true }));
    }
    setSentAt(Date.now());
  };
  return { label, feedback, locked, done, again, press };
}

/**
 * The bottom line: model, usage, cost (all three must be kept). Cost is right-aligned so the amounts of several cards line up vertically;
 * all three in the same text: size 15 grey not bold, with the cost and usage in the same type (before the cost was one weight heavier). When there is no room, usage is dropped first and the cost is always complete.
 */
function Cost({ model, usage }: { model?: string; usage?: UsageLine }) {
  const t = useTheme();
  if (!model && !usage) return null;
  return (
    <View style={styles.cost}>
      {model ? <Text numberOfLines={1} style={{ color: t.textSub, fontSize: 15, lineHeight: 20, flexShrink: 0 }}>{model}</Text> : null}
      <Text numberOfLines={1} style={{ color: t.textSub, fontSize: 15, lineHeight: 20, flex: 1 }}>{usage?.usage}</Text>
      {usage?.usd ? <Text numberOfLines={1} style={{ color: t.textSub, fontSize: 15, lineHeight: 20, flexShrink: 0 }}>{usage.usd}</Text> : null}
    </View>
  );
}

/** "Waiting for you to decide · changed 21 files" -> the front part written heavier, the rest set apart, without joining them with a dot */
const parts = (s: string) => {
  const [tag, sub] = splitDot(s);
  return { tag, sub };
};
const mark = (q: string) => (q.trim() ? (x: string, st: any, n: number) => <Highlight text={x} q={q} style={st} lines={n} /> : undefined);

/** One card for something fixed with one step still left for you: what was done this time, a small button on the right; swipe left to ignore, tap to see everything. Shared by Home and the tasks page (the tasks page adds time and cost). */
type StuckRowProps = { c: StuckCard; online: boolean; onOpen: (id: string) => void; onRelease: (id: string) => void; onHide?: (id: string) => void; list?: boolean; /** When this task started */ started?: string | null; bare?: boolean; q?: string; selected?: boolean; /** Which item it was split from: a line under the task name (does not go to the parent when tapped; tapping it opens itself like tapping elsewhere on the card) */ from?: SplitFrom };
export const StuckRow = memo(function StuckRow({ c, online, onOpen, onRelease, onHide, list, started, bare, q = '', selected, from }: StuckRowProps) {
  const { t: tr } = useTranslation();
  const merge = useMerge(c, online);
  // If what was done cannot be read, write when it was fixed; the "Not merged yet" section header and the button already say it
  const did = c.done?.items[0]?.split('\n').find((x) => x.trim()) ?? c.done?.files ?? c.right;
  const verify = () => {
    animateNextLayout();
    sync.verify(c.id);
    justVerified.set(c.id, c.name);
    jvEmit();
    setTimeout(() => {
      if (!justVerified.delete(c.id)) return;
      animateRemove();
      jvEmit();
    }, UNDO_MS);
  };
  let btn: React.ReactNode = null;
  if (c.kind === 'waitRelease') btn = <RowButton label={tr('home.btnRelease')} onPress={() => onRelease(c.id)} />;
  else if (c.kind === 'waitVerify') btn = <RowButton label={tr('home.btnVerify')} feel="done" onPress={verify} />;
  // After tapping, the same position becomes a green check of the same size, leaving no faded button; if the merge did not succeed it changes back to "Merge again"
  else if (c.action) btn = <RowButton label={merge.done ? '' : merge.again ? tr('pane.mergeAgainShort') : tr('home.btnMerge')} status={merge.done ? 'done' : undefined} disabled={merge.locked && !merge.done} onPress={merge.press} />;
  return (
    <Row
      title={c.name}
      project={bare ? undefined : c.project}
      pc={bare ? undefined : c.pcLabel}
      time={shortWhen(useStarted(c.id, started), Date.now(), tr)}
      sub={merge.feedback?.text ?? did}
      subLines={2}
      subColor={merge.feedback?.color}
      selected={selected}
      draw={mark(q)}
      foot={list ? <Cost model={c.model} usage={c.usage} /> : undefined}
      onPress={() => onOpen(c.id)}
      menu={rowMenu(tr, !!onHide)}
      onMenu={(id) => (id === 'hide' ? onHide?.(c.id) : onOpen(c.id))}
      action={btn}
      from={from}
    />
  );
});

/** The same recurring item: one card, saying how many times it ran today and how much it used in total, tap to see each run. */
const RepeatCard = memo(function RepeatCard({ r, bare, q = '', onOpen }: { r: RepeatRow; bare?: boolean; q?: string; onOpen: (key: string) => void }) {
  return (
    <Row
      label={`${r.row.name} ${r.line}`}
      project={bare ? undefined : r.row.project}
      pc={bare ? undefined : r.row.pcLabel}
      title={r.row.name}
      {...parts(r.line)}
      draw={mark(q)}
      foot={<Cost usage={r.usage} />}
      onPress={() => onOpen(r.key)}
    />
  );
});

/** One card on the tasks page (the same kind as Home "In progress", with an extra line for model, usage, cost): for in-progress ones a large ring on the left says which step, the third line says this step; orange text for ones waiting on you; for stopped ones say stopped and how many files changed. */
type DoingProps = { r: DoingRow; task: Task; now: number; bare?: boolean; q?: string; selected?: boolean; online: boolean; offlineSince: number; onOpen: (id: string) => void; onHide: (id: string) => void; from?: SplitFrom; /** Whether pinned; "Pin" is in the long-press menu only when onPin is given */ pinned?: boolean; onPin?: (id: string, on: boolean) => void; onSeen?: (id: string) => void; /** In a list sorted by latest activity: the top right shows the time of the latest activity, not the start time */ lastAt?: number };
const DoingCard = memo(function DoingCard({ r, task, now, bare, q = '', selected, online, offlineSince, onOpen, onHide, from, pinned, onPin, onSeen, lastAt }: DoingProps) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const started = useStarted(task.id, task.started_at);
  const run = r.dot === 'green' || r.dot === 'red';
  const line = run ? runLine(task, r, now, tr) : undefined;
  // When the computer is offline, do not write by the current status, write "Was running {HH:MM} ago" (tasks #11)
  const ran = !online && offlineSince && task.busy ? tr('tasks.stRanBefore', { time: hhmm(offlineSince) }) : undefined;
  // Waiting on you: orange text says directly what you need to do (which one to allow, reply with a sentence), and the thing to allow takes at most two lines
  // The start of the status ("Needs you  Allow", "Has new result") is written heavier and colored, followed by which thing it is; said in one line (short and clear text)
  const said = ran
    ? { sub: ran }
    : line && !line.bad
      ? { sub: flat(line.sub || (online ? '' : (r.lead ?? ''))) }
      : r.head
        ? { tag: flat(r.head), sub: flat(r.status.slice(r.head.length).replace(/^\s*·\s*/, '')) || undefined }
        : parts(r.status);
  // The small dot at the top right: when the computer is really offline a grey dot that does not flash; while still connecting it follows how it was last time
  const m = markOf(r.dot);
  const dotMark = m === 'run' && (ran || offlineSince > 0) ? 'quiet' : (m ?? null);
  const fresh = r.dot === 'blue';
  const extra = [
    ...(onPin ? [{ id: 'pin', feel: 'done' as const, title: tr(pinned ? 'tasks.unpin' : 'tasks.pin'), symbol: pinned ? 'pin.slash' : 'pin' }] : []),
    ...(fresh && onSeen ? [{ id: 'seen', feel: 'done' as const, title: tr('tasks.seen'), symbol: 'checkmark.circle' }] : []),
  ];
  return (
    <Row
      project={bare ? undefined : r.project}
      pc={bare ? undefined : r.pcLabel}
      time={shortWhen(lastAt ?? started, now, tr)}
      mark={dotMark}
      pinned={pinned}
      title={r.name}
      dial={line ? <Dial ring={line.ring} color={dialColor(offlineSince > 0, line.bad)} /> : undefined}
      {...said}
      tagColor={ran ? undefined : r.dot === 'yellow' ? t.accentText : r.dot === 'red' || r.dot === 'fail' ? t.redText : fresh ? t.blueFg : undefined}
      // When really working, one line with a small green ring + "Thinking of the next step", the same as the Home "In progress" card; not written when the computer is offline
      beat={ran || offlineSince > 0 ? undefined : line?.beat}
      selected={selected}
      draw={mark(q)}
      foot={<Cost model={r.model} usage={r.usage} />}
      onPress={() => onOpen(r.id)}
      menu={rowMenu(tr, true, extra)}
      onMenu={(id) => (id === 'hide' ? onHide(r.id) : id === 'pin' ? onPin?.(r.id, !pinned) : id === 'seen' ? onSeen?.(r.id) : onOpen(r.id))}
      from={from}
    />
  );
});

/** The few actions a row needs: open, ignore, go publish, tap to open each recurring run; where pin is given (the tasks page) it can be pinned, and where seen is given "Seen" can be tapped */
export type TaskActs = { open: (id: string) => void; hide: (id: string) => void; release: (id: string) => void; repeat: (key: string) => void; pin?: (id: string, on: boolean) => void; seen?: (id: string) => void };

/**
 * One item in the tasks page column. Home "Recent tasks" uses exactly this (kept consistent with the tasks page, not drawn as another kind):
 * recurring ones merged into one row, ones needing your action are cards with buttons, the rest one card per item, with the same look, text and swipe-left to ignore.
 */
export function TaskListRow({ r, task, pc, now, acts, bare, q = '', selected, from, onLayout, latest }: { r: TaskRow; task?: Task; pc?: { online: boolean; lastSeen: number; connecting?: boolean }; now: number; acts: TaskActs; bare?: boolean; q?: string; selected?: boolean; from?: SplitFrom; onLayout?: (e: any) => void; /** A list sorted by latest activity (Home "Recent tasks", the tasks page by time): the top right shows the time of the latest activity, the same time used for sorting (turnAt), getting earlier from top to bottom */ latest?: boolean }) {
  const last = latest && task ? turnAt(task) || undefined : undefined;
  const { t: tr } = useTranslation();
  // Tasks page: swiping left, besides "Ignore" there is one more "Pin" button on the left (swipe left or long-press)
  const pin: SwipeMore | undefined = acts.pin && r.row ? { label: tr(r.pinned ? 'tasks.unpin' : 'tasks.pin'), symbol: r.pinned ? 'pin.slash.fill' : 'pin.fill', icon: 'chevronUp', onAction: () => acts.pin!(r.id, !r.pinned) } : undefined;
  // Swipe left "Ignore"; "Seen" for ones not seen is in the long-press menu (the special case of swipe-left "Seen" on the Home "has new result" block goes away together with that block)
  const swipe = { symbol: 'eye.slash.fill', icon: 'eyeOff' as const, label: tr('tasks.hide'), onAction: () => acts.hide(r.id) };
  if (r.repeat) {
    return (
      <View onLayout={onLayout}>
        <RepeatCard r={r.repeat} bare={bare} q={q} onOpen={acts.repeat} />
      </View>
    );
  }
  return (
    <SwipeRow onLayout={onLayout} {...swipe} more={pin}>
      {r.card ? (
        <StuckRow list c={r.card} started={last ? new Date(last).toISOString() : task?.started_at} bare={bare} q={q} selected={selected} online={pc?.online ?? false} onOpen={acts.open} onHide={acts.hide} onRelease={acts.release} from={from} />
      ) : task ? (
        <DoingCard r={r.row} task={task} now={now} bare={bare} q={q} selected={selected} {...seen(pc)} onOpen={acts.open} onHide={acts.hide} from={from} pinned={r.pinned} onPin={acts.pin} onSeen={acts.seen} lastAt={last} />
      ) : null}
    </SwipeRow>
  );
}

const styles = StyleSheet.create({
  cost: { flexDirection: 'row', alignItems: 'center', gap: 10, marginTop: 3 },
  // Small headings in the middle of a column (Today, Yesterday, Earlier, Pinned): small grey text, with a bit more gap from the previous card, sticking to their own section
  dayHead: { fontSize: 14, lineHeight: 18, fontWeight: '600', paddingLeft: 18, marginTop: 6, marginBottom: -4 },
  acts: { flexDirection: 'row', flexWrap: 'wrap', gap: 10, marginBottom: 2 },
  bar: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingLeft: 18, paddingRight: 14, paddingVertical: 10, minHeight: 60 },
  wrap: { paddingBottom: 110, gap: 12, paddingHorizontal: space.gutter },
  // After the single row at the top is removed, move down by 6, the same height as the Today and Me page names
  titleRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingLeft: 18, gap: 8, marginTop: 6, marginBottom: 2 },
  searchRow: { flexDirection: 'row', alignItems: 'center', gap: 10, marginBottom: 2 },
  search: { flex: 1, height: 44, borderRadius: 22, paddingLeft: 12, paddingRight: 10, flexDirection: 'row', alignItems: 'center', gap: 4 },
});
