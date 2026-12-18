// Home:
// top usage row -> needs you -> running -> recent tasks (the same list and the same kind of card as the task page) -> today's suggestions.
// There is no separate "new result" block; unseen ones are folded into "recent tasks".
// All data comes from the PC ledger (src/sync); when no PC is connected it shows PaneS3 and never sample data.
import React, { useEffect, useMemo, useReducer, useRef, useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { useKeepPlace } from '../../ui/keepPlace';
import { useTranslation } from 'react-i18next';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useIsFocused } from '@react-navigation/native';
import { ConnBanner, ConnWait } from '../../ui/Conn';
import { animateNextLayout, animateRemove, DELIVERED_HOLD_MS, OfflineBanner, Spinner, UNDO_MS } from '../../ui/kit';
import type { Task } from '../../sync/ledger.ts';
import { useTheme } from '../../theme/ThemeProvider';
import { font, space } from '../../theme/tokens';
import { computerOf, sync, syncSnapshot, useDaily, useSyncSeen } from '../../sync/store.ts';
import { ThinkAgainButton, ThinkAgainNote, useDailyOff } from '../today/ThinkAgain';
import { cardViewOf, laterCards, laterWindows, waitingCards, waitingInWindow, windowSince, type CardView } from './model.ts';
import { InWindowCard } from './InWindowCard';
import { LEFT_COLUMN, paneNav, pickDetail, useWide } from '../../ui/layout.ts';
import { TaskDetailScreen } from '../task/TaskDetailScreen';
import { usePairing } from '../../pairing/store.ts';
import { ConnectGuide, RemovedView } from '../pairing/ConnectComputerScreen';
import { EnableSheet, TopSuggestions, useTopSuggestions } from '../today/TodayScreen';
import { EmptyHome } from './EmptyHome';
import { JoinCards } from '../contacts/DeviceJoin';
import { usePeople } from '../../people/store.ts';
import { type SplitFrom } from '../tasks/split.ts';
import { useTaskLines } from '../tasks/taskLines.ts';
import { listed, setHidden, setIgnored, setLater, setSeen, useHidePending, withLater, withPending } from '../tasks/hide.ts';
import { Drop } from '../../ui/gel';
import { flat } from '../../ui/fmt.ts';
import { SwipeRow } from '../tasks/SwipeRow';
import { SwipeScroll } from '../../ui/swipeScroll';
import { seen, TaskListRow } from '../tasks/TasksScreen';
import { DOCK_H, ems, Head, HomeDecision, LaterBar, RunRow, UsageBar, UsageDock } from './HomeRows';
import { decideCards, dropGhost, expireGhosts, keepGhosts, markDone, nextExpiry, settleDone, type Done, type Ghost } from './ghosts.ts';
// Contact items: sorted into the same "needs you" list as window cards; tapping "Later" puts them in "Handle later"
import { useHomeAsks } from '../home/useHomeAsks.ts';
import { mixAsks, type HomeAsk } from '../home/askCards.ts';
import { HomeAskRow, HomeAskToast, LaterAsks } from '../home/HomeAskCard';
import { InPane } from '../../ui/page';
import { askPaneNav, setPaneAsk } from '../ask/nav.ts';
import { AskAnswerScreen } from '../ask/AskAnswerScreen';
import { AskDetailScreen } from '../ask/AskDetailScreen';
import { DraftScreen } from '../ask/DraftScreen';
import { decideRows, HOME_FIRST_TOP, HOME_ORDER, HOME_ROW_GAP, RUN_SHOW, aboveIds, homeBlocks, homeRecent, homeRunning, homeTops, landAt, newcomer, openedOf } from './home.ts';


/** For this long after jumping to the newly arrived one, taps do nothing: a hand about to tap the original one must not tap "Allow" on the new one by mistake. */
const SETTLE_MS = 600;
/** Within this distance of the top counts as "at the top": the newcomer is revealed directly. When scrolled down looking around it doesn't jump; only the number on the tab bar's Home changes (it used to scroll up wherever you were) */
const NEAR_TOP = 40;

export function PaneScreen({ navigation, route }: { navigation: any; route?: { params?: { jump?: number } } }) {
  const jump = route?.params?.jump;
  const wide = useWide();
  const wideInsets = useSafeAreaInsets();
  const t = useTheme();
  const { t: tr } = useTranslation();
  const [selected, pickTask] = useState<string | null>(null);
  // The right column has one contact item open (tapped from that Home card); switch away when a task is tapped or a new task arrives
  const [ask, setAsk] = useState<{ name: string; id: string } | null>(null);
  const setSelected = (id: string | null) => (setAsk(null), pickTask(id));
  const askNav = useMemo(() => askPaneNav(navigation, (name, id) => setAsk({ name, id }), () => setAsk(null)), [navigation]);
  useEffect(() => {
    setPaneAsk(wide ? (ask?.id ?? null) : null);
    return () => setPaneAsk(null);
  }, [wide, ask?.id]);
  // When the right column has just switched to the new arrival it also can't be tapped for a moment, like the cards in the left column
  const [settling, setSettling] = useState(false);
  const toNew = (id: string) => {
    setSelected(id);
    setSettling(true);
    setTimeout(() => setSettling(false), SETTLE_MS);
  };
  const ledger = useSyncSeen(useIsFocused()).ledger;
  useHidePending(); // Ones just ignored stop counting immediately
  if (wide) {
    // Wide screen: left column is Pane, right column is the opened item; if none has been tapped, open the most deserving: the same as the top of the left column, and ones waiting in a window count too
    const asks = ledger
      ? [...waitingCards(ledger.cards), ...waitingInWindow(ledger.tasks, ledger.cards).map((x) => ({ kind: 'window', task_id: x.id, since: new Date(windowSince(x)).toISOString() }))]
      : [];
    const shown = pickDetail(selected, asks, withPending(ledger?.tasks ?? []));
    return (
      <View style={{ flex: 1, flexDirection: 'row', backgroundColor: t.bg, paddingLeft: wideInsets.left, paddingRight: wideInsets.right }}>
        <View style={{ width: LEFT_COLUMN, borderRightWidth: StyleSheet.hairlineWidth, borderRightColor: t.separator }}>
          {/* When a new one arrives the right column also switches to it (same as the Mac main window) */}
          <PaneMain navigation={navigation} onOpenTask={setSelected} onOpenAsk={askNav.open} onNew={toNew} jump={jump} />
        </View>
        <View style={{ flex: 1 }} pointerEvents={settling ? 'none' : 'auto'}>{ask ? <AskPane key={`${ask.name}:${ask.id}`} ask={ask} navigation={askNav} /> : shown ? <TaskDetailScreen key={shown} route={{ params: { id: shown, auto: shown !== selected } }} navigation={paneNav(navigation, setSelected)} /> : <WideEmpty />}</View>
      </View>
    );
  }
  return <PaneMain navigation={navigation} jump={jump} onOpenTask={(id) => navigation.navigate('TaskDetail', { id, from: tr('tab.pane') })} />;
}

/** One contact item in the right column: the same page as the full-screen one on the phone, just without back */
function AskPane({ ask, navigation }: { ask: { name: string; id: string }; navigation: any }) {
  const route = { params: { id: ask.id } };
  return (
    <InPane.Provider value>
      {ask.name === 'AskDraft' ? <DraftScreen route={route} navigation={navigation} /> : ask.name === 'AskAnswer' ? <AskAnswerScreen route={route} navigation={navigation} /> : <AskDetailScreen route={route} navigation={navigation} />}
    </InPane.Provider>
  );
}

/** When there is nothing at all in two-column: one line of gray text in the center of the right column. Also used by the task page. */
export function WideEmpty() {
  const t = useTheme();
  const { t: tr } = useTranslation();
  return (
    <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', padding: space.gutter }}>
      <Text style={{ fontSize: font.sub, color: t.textFaint, textAlign: 'center' }}>{tr('tasks.wideEmpty')}</Text>
    </View>
  );
}

// Of the cards the ledger withdrew, these kinds stay in place a while: answered on the PC first / answered by another phone (gray bar, 5 seconds), answered by this phone (green check, 1 second)
const KEEP = new Set(['answered_on_pc', 'answered_by_other_phone', 'answered_on_phone']);
// In a backfill (calm) only the card this phone just answered stays (the green check "window received" finishes as usual); ones answered earlier on the PC or on another phone are removed directly
const KEEP_CALM = new Set(['answered_on_phone']);

function PaneMain({ navigation, onOpenTask, onOpenAsk, onNew, jump }: { navigation: any; onOpenTask: (id: string) => void; /** In two-column the contact item opens in the right column; not given on the phone, which pushes a full page */ onOpenAsk?: (name: string, id: string) => void; onNew?: (taskId: string) => void; jump?: number }) {
  // How many cards my new device asks contacts for (put at the very top of "needs you")
  const nJoin = usePeople((x) => x.joins.length);
  const insets = useSafeAreaInsets();
  const t = useTheme();
  const { t: tr } = useTranslation();
  const focused = useIsFocused();
  // When Home isn't being looked at (on another tab, tapped into details) follow more slowly, so as not to compete with the page you tapped
  const s = useSyncSeen(focused);
  // This ledger was backfilled (on opening the app or reconnecting the PC fills in what's missing and swaps it in at once; store.ts calmRev): no animation, withdrawn cards don't leave the "answered on the PC first" gray bar,
  // and no auto-scroll to the newcomer -- you finished those things on the PC long ago (otherwise opening the app replays a day's events). What counts is that ledger, and redrawing any number of times gives the same
  const calmAt = useRef({ rev: s.calmRev, ledger: s.ledger });
  if (s.calmRev !== calmAt.current.rev) calmAt.current = { rev: s.calmRev, ledger: s.ledger };
  const calm = s.ledger === calmAt.current.ledger;
  const hideVer = useHidePending(); // Swipe-left ignore, "handle later": tapped, and immediately removed from Home
  const { phone, links } = usePairing();
  const now = Date.now();
  // Compute once per minute ("N minutes without activity" is only to the minute)
  const minuteNow = Math.floor(now / 60_000) * 60_000;
  const asks = useHomeAsks(minuteNow);
  // "Today's suggestions" listed in full, at the very bottom (the same data as the Today page)
  const top = useTopSuggestions(Infinity);
  const [enableDaily, setEnableDaily] = useState(false);
  // How tall the "waiting for you" block is drawn (0: the count isn't 0 but nothing is drawn, so it doesn't count as a section)
  const [decideH, setDecideH] = useState(1);
  // A new one arrived: if already at the top, reveal it; when scrolled down looking around, don't jump
  const scrollRef = useRef<ScrollView>(null);
  const topH = useRef(insets.top + DOCK_H); // Status bar plus the floating usage strip
  const keep = useKeepPlace(scrollRef, { top: topH.current, nearTop: NEAR_TOP });
  const at = useRef({ view: 0, title: 0, list: 0, first: 0, y: 0, run: 0, merge: 0, sug: 0 }); // How tall a screen is, where the title and list begin, how tall the topmost one is
  const knownIds = useRef<Set<string> | null>(null);
  const [landing, setLanding] = useState(0);
  const [settling, setSettling] = useState(false);

  // Cards in the ledger (most recent on top), plus the gray bar "answered on the PC first" kept for 5 seconds
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const cards = useMemo(() => (s.ledger ? withLater(s.ledger.cards) : undefined), [s.ledger?.cards, hideVer]);
  const live: CardView[] = useMemo(() => (s.ledger && cards ? waitingCards(cards).map((c) => cardViewOf(c, s.ledger!.tasks, minuteNow, tr)) : []), [s.ledger, cards, minuteNow, tr]);
  // Those in "Handle later": collapsed to one row by default, tap to spread out below, still answerable and can be put back
  const [laterOpen, setLaterOpen] = useState(false);
  const laterList: CardView[] = useMemo(() => (s.ledger && cards ? laterCards(cards).map((c) => cardViewOf(c, s.ledger!.tasks, minuteNow, tr)) : []), [s.ledger, cards, minuteNow, tr]);
  // Just ignored from "Handle later": an in-place row "Ignored" with undo, collapsed after 5 seconds
  const [ignored, setIgnoredLines] = useState<{ id: string; window: boolean; title: string; at: number }[]>([]);
  const laterWins = useMemo(() => (s.ledger ? laterWindows(s.ledger.tasks, s.ledger.cards).filter((x) => !ignored.some((g) => g.window && g.id === x.id)) : []), [s.ledger, ignored]);
  const nLater = laterList.length + laterWins.length + asks.later.length;
  // "Handle later" items are placed one by one at their original positions, and the row just ignored stays where it was
  const laterRows = useMemo(() => {
    const rows: ({ k: 'card'; v: CardView } | { k: 'win'; x: Task } | { k: 'gone'; g: (typeof ignored)[number] })[] = [...laterList.map((v) => ({ k: 'card' as const, v })), ...laterWins.map((x) => ({ k: 'win' as const, x }))];
    for (const g of [...ignored].sort((a, b) => a.at - b.at)) rows.splice(Math.min(g.at, rows.length), 0, { k: 'gone', g });
    return rows;
  }, [laterList, laterWins, ignored]);
  // When nothing is waiting for you and only the "Handle later" row is left: only the card spacing is kept between it and the next section
  const laterAlone = nLater > 0 && !laterOpen;
  const inWindowLive = useMemo(() => (s.ledger ? waitingInWindow(s.ledger.tasks, s.ledger.cards) : []), [s.ledger]);
  // After tapping "Skip for now" or "Stop it" on an "Waiting for you in the window" card, once the window accepts it the card is no longer in the list: hold it on the frame it leaves,
  // finish showing the green check "window received", then collapse smoothly (seen in a simulator recording: it used to disappear right after the spinner)
  const actedIw = useRef(new Set<string>());
  const iwPrev = useRef<Task[]>([]);
  const [iwGhosts, setIwGhosts] = useState<Task[]>([]);
  const iwGoneNow = iwPrev.current.filter((t) => actedIw.current.has(t.id) && !inWindowLive.some((x) => x.id === t.id) && !iwGhosts.some((x) => x.id === t.id));
  const inWindow = [...inWindowLive, ...iwGhosts.filter((g) => !inWindowLive.some((x) => x.id === g.id)), ...iwGoneNow];
  useEffect(() => {
    const gone = iwPrev.current.filter((t) => actedIw.current.has(t.id) && !inWindowLive.some((x) => x.id === t.id));
    if (gone.length) {
      const ids = gone.map((t) => t.id);
      ids.forEach((id) => actedIw.current.delete(id));
      setIwGhosts((g) => [...g.filter((x) => !ids.includes(x.id)), ...gone]);
      setTimeout(() => {
        animateNextLayout();
        setIwGhosts((g) => g.filter((x) => !ids.includes(x.id)));
      }, DELIVERED_HOLD_MS); // When the window accepts it, it leaves the list, so hold for a second from then (shorter than the 2 seconds of the green check on the card, so the original button doesn't flash back before collapsing)
    }
    iwPrev.current = inWindowLive;
  }, [inWindowLive]);
  // Cards the ledger withdrew and that stay in place first (mine: answered by this phone, kept to finish showing "window received" before collapsing). How they're recorded: see ghosts.ts
  const [ghosts, setGhosts] = useState<Ghost<CardView>[]>([]);
  const mineIds = useMemo(() => new Set(ghosts.filter((g) => g.mine).map((g) => g.v.id)), [ghosts]);
  // Removed ones (the card collapsed itself, or was removed by the deadline fallback): a late "keep" in the same frame doesn't put them back
  // (for a card answered on the conversation page, the card's effect runs first and says "I'm gone", then Home's effect runs later and records it as kept in place, leaving an empty row forever);
  // one still in the ledger but collapsed itself isn't drawn either. It gets cleared (ghosts.ts settleDone)
  const goneIds = useRef<Done>(new Map());
  // When one is removed Home redraws once: otherwise the row "kept on the withdrawal frame" would wait until the next ledger change to be removed
  const [goneVer, bumpGone] = useReducer((n: number) => n + 1, 0);
  const prev = useRef<CardView[]>([]);
  const order = useRef(new Map<string, number>());
  useEffect(() => {
    const ids = new Set(live.map((c) => c.id));
    // One newly appearing in the ledger is a new question and doesn't count as removed; ones not in the ledger and removed long enough ago are cleared
    goneIds.current = settleDone(goneIds.current, new Set(prev.current.map((c) => c.id)), ids, Date.now());
    const gone = prev.current.filter((c) => !ids.has(c.id));
    const kept = gone.filter((c) => (calm ? KEEP_CALM : KEEP).has(sync.removedReason(c.id) ?? '')).map((c) => ({ v: c, mine: sync.removedReason(c.id) === 'answered_on_phone' }));
    if (kept.length) setGhosts((g) => keepGhosts(g, kept, goneIds.current, Date.now()));
    prev.current = live;
  }, [live]);
  // Fallback: each is kept at most GHOST_MAX_MS, Home removes it when time is up, relying on neither the card's own timer nor the animation finishing. Normal ones collapse themselves before this
  useEffect(() => {
    const at = nextExpiry(ghosts);
    if (at === null) return;
    const timer = setTimeout(() => {
      // One whose id came back into the ledger isn't recorded as removed (it is a live card and is drawn as usual)
      const { gone, done } = expireGhosts(ghosts, Date.now(), new Set(prev.current.map((c) => c.id)));
      if (!gone.length) return;
      goneIds.current = markDone(goneIds.current, done, Date.now());
      animateNextLayout();
      setGhosts((g) => g.filter((x) => !gone.includes(x.v.id)));
      bumpGone();
    }, Math.max(0, at - Date.now()));
    return () => clearTimeout(timer);
  }, [ghosts]);
  // The gray bar stays in place: reinsert it at its original position (sorted by waiting time).
  // A just-withdrawn card is kept on the frame it is withdrawn (the effect above only puts it into ghosts on the next frame): otherwise the card is removed first and then put back as a new card,
  // forgetting it is being sent, so the green check "window received" can't appear (found in a simulator recording)
  const shown = useMemo(() => {
    const keptNow = prev.current.filter((c) => !live.some((l) => l.id === c.id) && !ghosts.some((g) => g.v.id === c.id) && (calm ? KEEP_CALM : KEEP).has(sync.removedReason(c.id) ?? ''));
    // Removed ones never count (including those still in the ledger that collapsed themselves): the title, the count and this block's spacing only count cards actually drawn
    const all = decideCards(live, ghosts, keptNow, goneIds.current);
    // Ones asked at the same moment are sorted by order of first appearance, so a kept card doesn't jump behind other cards
    for (const x of all) if (!order.current.has(x.v.id)) order.current.set(x.v.id, order.current.size);
    // Draw the same card only once (if the ledger somehow has a duplicate, React reports duplicate keys and the card could be drawn twice)
    const seen = new Set<string>();
    return all.filter((x) => !seen.has(x.v.id) && !!seen.add(x.v.id)).sort((a, b) => b.v.since - a.v.since || order.current.get(a.v.id)! - order.current.get(b.v.id)!);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [live, ghosts, goneVer]);
  // Doesn't count before the ledger arrives; the first one obtained is the existing one and doesn't count as "new"
  const waitingIds = s.ledger ? decideRows(live, inWindowLive.map((x) => ({ x, since: windowSince(x) })), Infinity).map((r) => r.card?.id ?? `win:${r.window!.x.id}`) : null;
  const waitingKey = waitingIds?.join('|');
  useEffect(() => {
    if (!waitingIds) return;
    const id = newcomer(knownIds.current, waitingIds);
    knownIds.current = new Set(waitingIds);
    if (!id || at.current.y > NEAR_TOP || calm) return;
    setLanding((n) => n + 1);
    if (focused) {
      setSettling(true);
      setTimeout(() => setSettling(false), SETTLE_MS);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [waitingKey]);
  // Scroll to the most recent: a new one arrived while at the top, or came in by tapping a notification (jump, no matter where it was scrolled). Scroll after layout is measured
  const landed = useRef(0);
  useEffect(() => {
    if (!focused || landing === landed.current) return;
    const timer = setTimeout(() => {
      landed.current = landing;
      // Arrived while on another page, entered by tapping a notification: in two-column the right column also switches to the most recent
      const top = waitingIds?.[0];
      const card = live.find((c) => c.id === top);
      if (top && card?.kind !== 'release') onNew?.(card?.taskId ?? top.slice(4));
      const { view, title, list, first } = at.current;
      scrollRef.current?.scrollTo({ y: landAt(list + first, title, view, topH.current), animated: true });
    }, 120);
    return () => clearTimeout(timer);
    // Scroll once only when "a new one arrived" or when returning to this page; live and waitingIds are replaced on every sync, and putting them in would scroll once per message
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focused, landing, insets.top]);
  useEffect(() => {
    if (jump) setLanding((n) => n + 1);
  }, [jump]);
  // Tapping the tab bar's "Home" when already on Home: back to the top (all system apps do this; a new one no longer jumps automatically, so use this to get back at once)
  useEffect(() => navigation.addListener?.('tabPress', () => focused && scrollRef.current?.scrollTo({ y: 0, animated: true })), [navigation, focused]);
  // "Needs you" is all spread out, as many as there are (it used to show 6 first, and "View all N" spread them in place)
  const rows = mixAsks(
    decideRows(
      shown.map((x) => ({ ...x, since: x.v.since })),
      inWindow.map((x) => ({ x, since: windowSince(x) })),
      Infinity,
    ),
    asks.now,
  );
  // "Running" shows RUN_SHOW first, "N more" expands in place when tapped; leaving Home and coming back restores showing only a few
  const [runOpen, setRunOpen] = useState(false);
  useEffect(() => {
    if (!focused) setRunOpen(false);
  }, [focused]);
  // Only one of the waiting is expanded: whichever is tapped expands; while the expanded one is there it stays it, and a newcomer doesn't push it away; when answered, the next is expanded
  const [opened, setOpened] = useState<string | null>(null);
  const keepOpen = useRef<string | null>(null);
  const openId = openedOf(
    opened && rows.some((r) => rowId(r) === opened) ? opened : keepOpen.current,
    // Ones that must be tapped into to answer also expand in place (write out the question, one "Go answer" button), so any one can be the expanded one
    rows.filter((r) => !r.card?.ghost).map((r) => ({ id: rowId(r), inline: true })),
  );
  keepOpen.current = openId;
  // Ignored ones and ones in archived projects aren't listed; ones needing your decision still stay above
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const tasks = useMemo(() => listed(withPending(s.ledger?.tasks ?? [])), [s.ledger?.tasks, hideVer]);
  const runningRows = useMemo(() => (cards ? homeRunning(tasks, cards, minuteNow, tr) : []), [tasks, cards, minuteNow, tr]);
  // "Recent tasks": ones already in "needs you" and "running" above aren't listed again;
  // ones hidden inside "N more" are also running and don't count in "recent tasks". Unseen ones are no longer a separate "new result" block, and are listed here
  // Cards in "handle later" and ones stuck waiting in a window are also deducted (same as Mac)
  const shownIds = useMemo(
    () => aboveIds(rows.map((r) => r.card?.v.taskId ?? r.window?.x.id ?? ''), s.ledger?.tasks ?? [], cards ?? [], runningRows.map((r) => r.id)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [rows, runningRows, cards, s.ledger?.tasks],
  );
  const recentRows = useMemo(() => (cards ? homeRecent(tasks, cards, shownIds, minuteNow, tr) : []), [tasks, cards, shownIds, minuteNow, tr]);
  const byId = useMemo(() => new Map(tasks.map((x) => [x.id, x])), [tasks]);
  // The split-off one: the card gets an extra line "Split from 'X'". The parent being ignored or archived can still be found, so search all tasks
  const parents = useTaskLines(s.ledger?.tasks);
  // Each card gets the same few functions: if the card's content is unchanged, it doesn't redraw
  const go = useRef({ onOpenTask, navigation });
  go.current = { onOpenTask, navigation };
  const acts = useMemo(
    () => ({
      open: (id: string) => go.current.onOpenTask(id),
      hide: (id: string) => {
        animateNextLayout();
        setHidden(id, true);
      },
      release: (id: string) => {
        const rc = syncSnapshot().ledger?.cards.find((x) => x.kind === 'release' && x.task_id === id);
        if (rc) go.current.navigation.navigate('Release', { cardId: rc.id });
        else go.current.onOpenTask(id);
      },
      repeat: (key: string) => go.current.navigation.navigate('RepeatTasks', { repeat: key }),
      // Seen: the blue dot goes out at once, the card stays in place, then the PC is told
      seen: (id: string) => {
        animateNextLayout();
        setSeen(id);
      },
      usage: () => go.current.navigation.navigate('Usage'),
      openCard: (v: CardView) => (v.kind === 'release' ? go.current.navigation.navigate('Release', { cardId: v.id }) : go.current.onOpenTask(v.taskId)),
      // The card collapsed itself: record it as removed, and Home redraws once to take that row away
      gone: (id: string) => {
        goneIds.current = markDone(goneIds.current, [id], Date.now());
        setGhosts((g) => dropGhost(g, id));
        bumpGone();
      },
      later: (id: string, on: boolean) => {
        animateNextLayout();
        setLater(id, on);
      },
      // Ignore: only removes it from the list, doesn't answer for you, and that task still waits (you can still answer after tapping into the task); swipe left or long-press menu
      ignore: (id: string, window: boolean, title: string, at: number) => {
        animateNextLayout();
        if (window) sync.windowAct(id, 'ignore');
        else setIgnored(id, true);
        setIgnoredLines((g) => [...g.filter((x) => x.id !== id), { id, window, title, at }]);
        // "Ignored · Undo" stays 4 seconds, first fades out, then collapses smoothly (phone and Mac unified)
        setTimeout(() => (animateRemove(), setIgnoredLines((g) => g.filter((x) => x.id !== id))), UNDO_MS);
      },
      unignore: (id: string, window: boolean) => {
        animateNextLayout();
        if (window) sync.windowAct(id, 'unignore');
        else setIgnored(id, false);
        setIgnoredLines((g) => g.filter((x) => x.id !== id));
      },
      acted: (id: string) => void actedIw.current.add(id),
      toggle: (id: string) => {
        animateNextLayout();
        setOpened(id);
      },
    }),
    [],
  );

  // One more, one fewer, a different one expanded: yield smoothly without jumping (tasks are always changing and the whole page flickers).
  // This has to be settled before drawing, so it's written here, not in an effect
  // The people who don't fit are written as one row "N more new messages", which also counts as something in "needs you"
  const nDecide = shown.length + inWindow.length + asks.now.length + asks.more.people;
  const look = [[openId, ...rows.map(rowId), nLater, s.link].join(' '), runningRows.map((r) => r.id).join(' '), recentRows.map((r) => r.id).join(' '), `${top.items.length}`];
  const lastLook = useRef(look);
  const changed = look.map((x, i) => x !== lastLook.current[i]);
  if (changed.includes(true)) {
    lastLook.current = look;
    // The block that changed has scrolled above and is invisible: no animation, the system fills in the scroll position on the spot and the part being watched doesn't move; filling in during an animation would slide slightly
    const below = [at.current.run || at.current.merge || at.current.sug, at.current.merge || at.current.sug, at.current.sug, 0]; // Where the block below each block begins
    const seenIt = changed.some((x, i) => x && (!below[i] || below[i] > at.current.y + topH.current));
    if (focused && s.ledger && seenIt && !calm) animateNextLayout();
  }

  if (phone.kind === 'removed') {
    // This phone was removed on another device
    return (
      <View style={{ flex: 1, paddingTop: insets.top, backgroundColor: t.bg }}>
        <RemovedView navigation={navigation} />
      </View>
    );
  }

  // No PC connected yet (the four tabs exist even without a PC, and Home guides you to connect one): new messages from others on top, with a short guide in one block below
  if (links.length === 0) return <NoPcHome navigation={navigation} asks={asks} nJoin={nJoin} onOpenAsk={onOpenAsk} />;

  // Nothing in hand yet (just paired, reinstalled, new phone; not yet getting the connected PC's first reply also counts): no gray placeholder cards, just one sentence in the middle about how far along it is.
  // The usage strip at the top and "+ New task" aren't drawn either: that row would say "Connecting to PC..." too, so the same sentence doesn't appear twice; when content arrives the whole page swaps to the real Home at once.
  // Existing users don't get here: last time's content is stored on the phone and read before the launch screen goes away (sync/firstScreen.ts).
  if (!s.configured || !s.ledger) return <ConnWait s={{ ...s, loaded: false }} hint={tr('pane.waitHint')} top={insets.top + 2} body={tr('pane.offlineHint')} />;

  // When the "waiting for you" block has nothing at all (nothing waiting, no handle later, nothing just ignored): the first section is the topmost block on the page, right against the usage row
  // (it used to hug it only when "Handle later" was collapsed; with none at all it left an extra gap like an ordinary section)
  // How much space above each section: one rule, homeTops in home.ts
  const home = homeBlocks({ decide: nDecide, recent: recentRows.length, suggest: top.items.length, running: runningRows.length }, nLater);
  // The "waiting for you" block counts as a section only when it is really drawn: when a just-answered check-marked card collapses,
  // or when waiting in a window but what it is waiting for isn't known yet, the count isn't 0 but there's no height at all, and "doing" below is still pushed down a full section of spacing, leaving a big gap at the top
  const shownBlocks = HOME_ORDER.filter((k) => (k === 'decide' ? (nDecide > 0 || nLater > 0 || ignored.length > 0) && decideH > 1 : k === 'running' ? runningRows.length > 0 : k === 'recent' ? recentRows.length > 0 : !!top.batch && top.items.length > 0));
  const tops = homeTops([...shownBlocks], laterAlone && nDecide === 0 && ignored.length === 0);

  const bars = Math.max(1, s.computers.length);
  const multi = s.computers.length > 1;
  const labelW = Math.ceil(Math.max(0, ...s.computers.map((c) => ems(c.label ?? ''))) * 13) + 2; // Name size 13
  topH.current = insets.top + DOCK_H * bars;
  // Each block records where it is (for managing the scroll position itself); a block not drawn this time counts as absent
  const keepList = s.ledger && (nDecide > 0 || nLater > 0 || ignored.length > 0) ? keep.mark('list') : undefined;
  const none = () => {};
  const keepRun = runningRows.length > 0 ? keep.at('h-run') : none;
  // The "Needs you" subtitle: shows only when cards waiting for you are actually drawn; with only the "Handle later" row,
  // or when the count isn't 0 but nothing is drawn (decideH measures 0), it doesn't show, so there isn't a title hanging alone at the top
  const needHead = nDecide > 0 && decideH !== 0;
  const keepRecent = recentRows.length > 0 ? keep.at('h-recent') : none;
  const keepSug = top.batch && top.items.length > 0 ? keep.at('h-sug') : none;
  const toggleLater = () => (animateNextLayout(), setLaterOpen(!laterOpen));

  return (
    <View style={{ flex: 1, backgroundColor: t.grouped }}>
      <SwipeScroll
        ref={scrollRef}
        contentInsetAdjustmentBehavior="never"
        contentContainerStyle={[styles.wrap, { paddingTop: topH.current + HOME_FIRST_TOP }]}
        style={{ backgroundColor: t.grouped }}
        scrollIndicatorInsets={{ top: DOCK_H * bars }}
        // When rows above change, the part being watched doesn't move; when at the top it still reveals a newcomer. Don't use the system's "remember what I saw": it overshoots and leaves a gap at the top;
        // we manage it ourselves and always stay inside the content, see keepPlace.ts
        onLayout={(e) => {
          at.current.view = e.nativeEvent.layout.height;
          keep.onLayout(e);
        }}
        onContentSizeChange={keep.onContentSizeChange}
        scrollEventThrottle={32}
        onScroll={(e) => {
          at.current.y = e.nativeEvent.contentOffset.y;
          keep.onScroll(e);
        }}
      >
        {/* The PC sent a message this version doesn't recognize ("Update needed") */}
        {s.needsUpdate ? <OfflineBanner title={tr('pane.needsUpdate')} body={tr('pane.needsUpdateHint')} /> : null}
        <ConnBanner s={{ ...s, loaded: !!s.ledger }} body={tr('pane.offlineHint')} quiet />

        {/* In the first minute or two after a fresh install the PC is still reading past tasks and spend (computer.reading_past): say a sentence so Home doesn't look empty; the top row stays as is */}
        {s.computers.some((c) => c.online && c.computer?.reading_past) ? (
          <View style={styles.reading} accessibilityLiveRegion="polite">
            <Spinner small color={t.textSub} />
            <Text style={[styles.readingText, { color: t.textSub }]}>{tr('pane.readingPast')}</Text>
          </View>
        ) : null}

        {home.empty ? (
          // Nothing at all (fresh install, everything handled): not just a bare sentence, put something genuinely useful
          <EmptyHome navigation={navigation} onEnableDaily={() => setEnableDaily(true)} />
        ) : null}

        {/* My new device asks for contacts and chat history: at the very top of "needs you", one card per device; with nothing else for you to decide below it carries its own title */}
        {nJoin > 0 && !(s.ledger && nDecide > 0) ? (
          <>
            <Head top={0} title={tr('home.needYou')} />
            <View style={styles.list}>
              <JoinCards />
            </View>
          </>
        ) : null}

        {/* 1. Needs you: only one is expanded, the rest are one row, tap to expand in place; "Handle later" is at the bottom */}
        {s.ledger && (nDecide > 0 || nLater > 0 || ignored.length > 0) ? (
          <>
            {needHead ? <Head top={0} onTop={(y) => (at.current.title = y)} title={tr('home.needYou')} /> : null}
            <View
              style={[styles.list, decideH <= 1 ? { marginBottom: -HOME_ROW_GAP } : null]}
              pointerEvents={settling ? 'none' : 'auto'}
              onLayout={(e) => {
                at.current.list = e.nativeEvent.layout.y;
                if (!needHead) at.current.title = e.nativeEvent.layout.y;
                keepList?.(e);
                const h = e.nativeEvent.layout.height;
                setDecideH((was) => (Math.abs(was - h) < 1 ? was : h));
              }}
            >
              {nJoin > 0 && nDecide > 0 ? <JoinCards /> : null}
              {rows.map((r, i) => {
                const id = rowId(r);
                return (
                  <View key={id} onLayout={i === 0 ? (e) => (at.current.first = e.nativeEvent.layout.height) : undefined}>
                    {r.ask ? (
                      <HomeAskRow c={r.ask} who={asks.who(r.ask.peer)} open={openId === id} onToggle={acts.toggle} onOpen={onOpenAsk} />
                    ) : r.window ? (
                      <InWindowCard task={r.window.x} now={minuteNow} open={openId === id} onToggle={acts.toggle} onOpen={acts.open} onActed={acts.acted} from={parents.get(r.window.x.id)} />
                    ) : (
                      <HomeDecision
                        v={r.card!.v}
                        started={byId.get(r.card!.v.taskId)?.started_at}
                        open={openId === id}
                        online={computerOf(s, r.card!.v.id)?.online ?? false}
                        handledOnPc={r.card!.ghost && !mineIds.has(r.card!.v.id) && sync.removedReason(r.card!.v.id) !== 'answered_on_phone'}
                        deliveredHere={r.card!.ghost && (mineIds.has(r.card!.v.id) || sync.removedReason(r.card!.v.id) === 'answered_on_phone')}
                        onToggle={acts.toggle}
                        onOpen={acts.openCard}
                        onGone={acts.gone}
                        onLater={r.card!.ghost || r.card!.v.kind === 'release' ? undefined : acts.later}
                        from={parents.get(r.card!.v.taskId)}
                      />
                    )}
                  </View>
                );
              })}
              {/* Others' messages show at most three people; if more, write how many more there are in total, and tapping goes to Contacts */}
              {asks.more.items > 0 ? <LaterBar go open={false} text={tr('home.ask.moreNew', { n: asks.more.items })} onPress={() => navigation.navigate('Contacts')} /> : null}
              {nLater > 0 ? <LaterBar text={tr('home.later', { n: nLater })} open={laterOpen} onPress={toggleLater} alone={nDecide === 0} /> : null}
              {laterOpen ? <LaterAsks list={asks.later} who={asks.who} onOpen={onOpenAsk} /> : null}
              {(laterOpen ? laterRows : laterRows.filter((r) => r.k === 'gone')).map((r, i, all) => {
                // Its rank among the not-ignored ones (after ignoring, the "Ignored" row stays in this position)
                const at = all.slice(0, i).filter((x) => x.k !== 'gone').length;
                if (r.k === 'gone')
                  return (
                    <View key={`ignored-${r.g.id}`} style={styles.ignored}>
                      <Text style={{ color: t.textSub, fontSize: 15, lineHeight: 20, flex: 1 }} numberOfLines={2}>{flat(tr('pane.ignoredLine', { title: r.g.title }))}</Text>
                      <Drop label={tr('today.undo')} feel="done" onPress={() => acts.unignore(r.g.id, r.g.window)} />
                    </View>
                  );
                if (r.k === 'card') {
                  const v = r.v;
                  const drop = () => acts.ignore(v.id, false, v.title, at);
                  return (
                    <SwipeRow key={v.id} symbol="eye.slash.fill" label={tr('pane.ignore')} onAction={drop}>
                      <LaterDecision v={v} started={byId.get(v.taskId)?.started_at} online={computerOf(s, v.id)?.online ?? false} onOpen={acts.openCard} onLater={acts.later} onIgnore={drop} from={parents.get(v.taskId)} />
                    </SwipeRow>
                  );
                }
                const x = r.x;
                const drop = () => acts.ignore(x.id, true, x.in_window?.asked || x.name, at);
                return (
                  <SwipeRow key={x.id} symbol="eye.slash.fill" label={tr('pane.ignore')} onAction={drop}>
                    <LaterWindow task={x} now={minuteNow} onOpen={acts.open} onIgnore={drop} from={parents.get(x.id)} />
                  </SwipeRow>
                );
              })}
            </View>
          </>
        ) : null}

        {/* 3. Running */}
        {runningRows.length > 0 ? (
          <>
            <Head top={tops.running} onTop={(y) => ((at.current.run = y), keepRun(y))} title={tr('home.running')} />
            {(runOpen ? runningRows : runningRows.slice(0, RUN_SHOW)).map((r) => (
              <SwipeRow key={r.id} onLayout={keep.mark(`run-${r.id}`)} symbol="eye.slash.fill" label={tr('tasks.hide')} onAction={() => acts.hide(r.id)}>
                <RunRow task={byId.get(r.id)!} r={r} now={minuteNow} {...seen(computerOf(s, r.id))} onOpen={acts.open} onHide={acts.hide} from={parents.get(r.id)} />
              </SwipeRow>
            ))}
            {/* More than RUN_SHOW: one row "N more", tap to expand in place, and once expanded it becomes "Collapse" (same look as the "Handle later" row).
                The extra ones are placed above this row, between it and the part being watched, so on expanding this row and the ones shown above don't move */}
            {runningRows.length > RUN_SHOW ? (
              <LaterBar text={runOpen ? tr('today.less') : tr('pane.moreLeft', { m: runningRows.length - RUN_SHOW })} open={runOpen} onPress={() => (animateNextLayout(), setRunOpen(!runOpen))} />
            ) : null}
          </>
        ) : null}

        {/* 3. Recent tasks: the first 10 of the task page's list, with the same order and cards as the task page,
            unseen ones included (blue-dot cards, formerly a separate "new result" block), with the right side going to the "Tasks" page; replaces the old "Done, waiting for you to merge" (the PC no longer guesses from branches) */}
        {recentRows.length > 0 ? (
          <>
            <Head top={tops.recent} onTop={(y) => ((at.current.merge = y), keepRecent(y))} title={tr('home.recent')} right={tr('home.all')} onRight={() => navigation.navigate('Tasks')} />
            {recentRows.map((r) => (
              <TaskListRow key={`recent-${r.id}`} latest r={r} task={byId.get(r.id)} pc={computerOf(s, r.id)} now={minuteNow} acts={acts} from={parents.get(r.id)} onLayout={keep.mark(`recent-${r.id}`)} />
            ))}
          </>
        ) : null}

        {/* 4. Today's suggestions: all, at the very bottom; the right side "All" goes to the "Today" page, like the sections above */}
        {top.batch && top.items.length > 0 ? (
          <>
            <Head top={tops.suggest} onTop={(y) => ((at.current.sug = y), keepSug(y))} title={tr('home.suggestions')} right={tr('home.all')} onRight={() => navigation.navigate('Today')} />
            <TopSuggestions navigation={navigation} batch={top.batch} items={top.items} />
          </>
        ) : !home.empty ? (
          // With no suggestions the title row still stays, "Today's suggestions  All >", with "Rethink" beside it as before: the Today page is entered only from here
          <SuggestHead navigation={navigation} onEnableDaily={() => setEnableDaily(true)} />
        ) : null}
      </SwipeScroll>
      <EnableSheet visible={enableDaily} onClose={() => setEnableDaily(false)} pc={top.batch?.pc} batchRev={top.batch ? `${top.batch.day}#${top.batch.revision}` : ''} />
      {/* No big title, date or report sentence: a floating usage strip at the top, and below it only things */}
      <UsageDock top={insets.top} rows={bars}>
        {/* "+ New task" is only in the first row, and the rows below leave the same width on the right; the name cell is as wide as the longest name, so the bars line up */}
        {s.computers.map((c, i) => (
          <UsageBar key={c.pc} c={c} link={s.link} hush={s.hush} label={multi ? c.label : undefined} labelW={multi ? labelW : undefined} now={minuteNow} pill={i === 0 ? 'show' : 'space'} onPress={acts.usage} />
        ))}
      </UsageDock>
      <HomeAskToast />
    </View>
  );
}

/**
 * Home when no PC is connected yet: Home is really the notification of new contact messages, which exist even without a PC -- those sent by others (one card per person, at most three people) go at the very top,
 * with the guide to connect a PC below (ConnectGuide: one sentence, one "Scan code" button, one row sending the download link to an email). The usage strip at the top, "New task" and today's suggestions all need a PC, so aren't drawn.
 */
function NoPcHome({ navigation, asks, nJoin, onOpenAsk }: { navigation: any; asks: ReturnType<typeof useHomeAsks>; nJoin: number; onOpenAsk?: (name: string, id: string) => void }) {
  const insets = useSafeAreaInsets();
  const t = useTheme();
  const { t: tr } = useTranslation();
  const [opened, setOpened] = useState<string | null>(null);
  const openId = openedOf(opened && asks.now.some((a) => a.id === opened) ? opened : null, asks.now.map((a) => ({ id: a.id, inline: true })));
  const toggle = (id: string) => (animateNextLayout(), setOpened(id));
  const any = nJoin > 0 || asks.now.length > 0 || asks.more.items > 0;
  return (
    <View style={{ flex: 1, backgroundColor: t.grouped }}>
      <SwipeScroll contentInsetAdjustmentBehavior="never" contentContainerStyle={[styles.wrap, { paddingTop: insets.top + 28 }]} style={{ backgroundColor: t.grouped }}>
        {any ? (
          <>
            <Head top={0} title={tr('home.needYou')} />
            <View style={styles.list}>
              {nJoin > 0 ? <JoinCards /> : null}
              {asks.now.map((a) => (
                <HomeAskRow key={a.id} c={a} who={asks.who(a.peer)} open={openId === a.id} onToggle={toggle} onOpen={onOpenAsk} />
              ))}
              {asks.more.items > 0 ? <LaterBar go open={false} text={tr('home.ask.moreNew', { n: asks.more.items })} onPress={() => navigation.navigate('Contacts')} /> : null}
            </View>
          </>
        ) : null}
        <View style={any ? { marginTop: 28 } : null}>
          <ConnectGuide onScan={() => navigation.navigate('ScanCode', { from: tr('tab.pane') })} />
        </View>
      </SwipeScroll>
      <HomeAskToast />
    </View>
  );
}

/** The title row when there are no suggestions: "Rethink" (or "Turn on daily suggestions" when daily suggestions are off) and "All >", with a line of small text below while "Rethink" is running */
function SuggestHead({ navigation, onEnableDaily }: { navigation: any; onEnableDaily: () => void }) {
  const { t: tr } = useTranslation();
  const batch = useDaily();
  const off = useDailyOff(batch?.pc, !batch);
  return (
    <>
      <Head title={tr('home.suggestions')} right={tr('home.all')} onRight={() => navigation.navigate('Today')} action={<ThinkAgainButton pc={batch?.pc} off={off} batchRev={batch ? `${batch.day}#${batch.revision}` : ''} onEnable={onEnableDaily} />} />
      <ThinkAgainNote pc={batch?.pc} />
    </>
  );
}

const rowId = (r: { card?: { v: CardView }; window?: { x: Task }; ask?: HomeAsk }): string => r.ask?.id ?? r.card?.v.id ?? `win:${r.window!.x.id}`;

/** One item in "Later": each is tapped open on its own, not competing with the one expanded in "waiting for you". */
function LaterDecision({ v, started, online, onOpen, onLater, onIgnore, from }: { v: CardView; started?: string | null; online: boolean; onOpen: (v: CardView) => void; onLater: (id: string, on: boolean) => void; onIgnore: () => void; from?: SplitFrom }) {
  const [open, setOpen] = useState(false);
  return <HomeDecision v={v} started={started} isLater open={open} online={online} onToggle={() => (animateNextLayout(), setOpen(true))} onOpen={onOpen} onLater={onLater} onIgnore={onIgnore} from={from} />;
}
function LaterWindow({ task, now, onOpen, onIgnore, from }: { task: Task; now: number; onOpen: (id: string) => void; onIgnore: () => void; from?: SplitFrom }) {
  const [open, setOpen] = useState(false);
  return <InWindowCard task={task} now={now} open={open} onToggle={() => (animateNextLayout(), setOpen(true))} onOpen={onOpen} onIgnore={onIgnore} from={from} />;
}

const styles = StyleSheet.create({
  // Items are placed directly in the scroll area (no extra wrapper): the system remembers where you were looking by them
  wrap: { paddingHorizontal: 16, gap: HOME_ROW_GAP, paddingBottom: 110 },
  list: { gap: 12 },
  ignored: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingLeft: space.rowLeft, paddingRight: space.rowRight, minHeight: 44 },
  reading: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingLeft: space.rowLeft, paddingRight: space.rowRight, minHeight: 44 },
  readingText: { fontSize: 15, flexShrink: 1 },
});
