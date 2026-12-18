import { useIsFocused, useNavigation } from '@react-navigation/native';
// Task detail (the conversation page).
// List info comes from the ledger; details (running commands, changes, commands, conversation) are requested from the computer on open.
// Opening it is the conversation: a task name bar on top, the conversation in the middle, a one-line-high composer at the bottom; the card waiting for your decision is the last item in the conversation.
import React, { memo, useCallback, useDeferredValue, useEffect, useMemo, useState } from 'react';
import { useKeepPlace } from '../../ui/keepPlace';
import { keyboardLift } from '../../ui/keyboardLift.ts';
import { AppState, Dimensions, Keyboard, LayoutAnimation, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View, type KeyboardEvent } from 'react-native';
import { useTranslation } from 'react-i18next';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { animateNextLayout, DELIVERED_HOLD_MS, ListRow, MONO, Shake } from '../../ui/kit';
import { BigButton, Busy } from '../../ui/buttons';
import { ComposerIcon, RoundAct } from '../../ui/composer';
import { Drop } from '../../ui/gel';
import { noteTaskOpened } from '../../push/push.ts';
import { ReplyActions } from '../../ui/Copyable';
import { SelText } from '../../ui/Selectable';
import { Markdown } from '../../ui/Markdown';
import { haptic, Sym } from '../../ui/native';
import { flat, projectLine, shortProject, startedAt } from '../../ui/fmt.ts';
import { Dial, dialColor, rowCard, styles as homeStyles } from '../pane/HomeRows';
import { BAR_H, TopBar, UNDER_H } from '../../ui/TopBar';
import { clockOf, looksStale } from '../../sync/stale.ts';
import { ConnBanner, ConnLine } from '../../ui/Conn';
import { useTheme } from '../../theme/ThemeProvider';
import { txt } from '../../theme/tokens';
import { computerOf, sync, useSendPhase, useSendStatus, useSyncPick, useTaskDetail } from '../../sync/store.ts';
import { fileOfMessage, outbox, sayState, stillMine, useOutbox, echoes, type Outgoing } from '../../sync/outbox.ts';
import { keepSame } from './stable.ts';
import { TermBlock } from '../../ui/Term';
import { cardView, cardViewOf, hhmm, type CardView } from '../pane/model.ts';
import { barCardOf, shownCard } from './barCard.ts';
import { modeOf } from './modes.ts';
import { setHidden, setSeen } from '../tasks/hide.ts';
import { DecisionCard, cardGrewLately } from '../pane/DecisionCard';
import { InWindowCard } from '../pane/InWindowCard';
import { DiffBlock } from '../../ui/Diff';
import { changedFiles, statusRow, whereLine } from './model.ts';
import { usageLine } from '../tasks/model.ts';
import { splitAround, splitOf } from '../tasks/split.ts';
import { splitQid } from '../../sync/multi.ts';
import { fmtTok } from '../me/usageModel.ts';
import { staleChecklist, buildTimeline, durClock, endLine, foldSummary, heartbeat, holdLive, itemAt, itemKeys, LIVE_HOLD_MS, liveDrawings, sameItem, type HeldLive, type Item, type Step, settledLine, timeMarks, turnReplies } from './timeline.ts';
import { earlyNowKey, earlyView, nextEarly, openingStep, sayStep, stuckKey, type Early, type EarlyStep } from './early.ts';
import { firstWords, gotBuzz, spokeIn } from './buzz.ts';
import { BAR_HOLD_MS, barHold, barShows, nowPieces, secondLine, type Second } from './nowBar.ts';
import { MenuSheet } from './MenuSheets';
import { Sheet } from '../../ui/Sheet';
import { AttachButton, ModelCorner } from './ModelCorner';
import { modelMenu, pickedModel, type AttachFrom } from './menus.ts';
import { currentModelId, isEffort, modelNote, taskCorner } from './modelEffort.ts';
import { dropUpload, onTrack, sendPicked, startUpload, trackOf } from '../../sync/composeFiles.ts';
import { fileIo } from './fileIo.ts';
import { compressVideo } from '../../sync/videoNative';
import type { Picked } from '../../sync/upload.ts';
import { AttachSheet } from './AttachSheet';
import { placeOf, sendNowFor } from './queued.ts';
import { SlashList } from './SlashList';
import { slashFill, slashMatches } from './slashCommands.ts';
import en from '../../i18n/locales/en.json';
import { PickedStrip } from './PickedStrip';
import { moveDraft, readDraft, useDraft } from '../../ui/drafts.ts';
import { useTyped } from '../../ui/quietTyping.ts';
import { hasAt } from './peopleAt.ts';
import { inSight, weave } from './peopleCards.ts';
import { PeopleGroup, usePeopleFlow } from './peopleMenu';
import { usePeopleTalk, type Extra } from './peopleTalk';
import { AtHint, AtList, atInk, HeldLine, markKey, useFreshInk, usePeopleAt } from './peopleWriter';
import { usePeople } from '../../people/store.ts';
import { sayHere, sendFilesHere } from '../../people/windowApp.ts';
import { openContact } from '../contacts/nav';
import { ownText } from './ownText.ts';
import { NoPicture, Picture, Pictures } from './Pictures';
import { matchPics, picPlaces, sentPics, useSentPics } from '../../sync/sentPics.ts';
import { Drawing, LIVE_DRAWINGS, drawingResizedLately } from './Drawing';
import { taskTitle, type Card, type Checklist, type DetailImage, type DetailMessage, type Task, type TaskDetail } from '../../sync/ledger.ts';
import { doneLine } from '../../sync/checklist.ts';
import { splitSentFiles } from './ownText.ts';
import { useClips, useVoiceConfig, useVoicePrefs } from '../../voice/store';
import { voicePrefs } from '../../voice/prefs';
import { clipForMessage, joinSaid, type Clip } from '../../voice/model';
import { DictationBar, useDictation } from '../../voice/dictate';
import { IntroSheet, PermSheet, PlayRow, Toast, useToast, voiceGate } from '../../voice/ui';
import { stoppable } from './background.ts';
import { makeStick, offEnd, upBy, STICK_AGAIN_ANIMATED_MS, type Stick } from './stick.ts';
import { backToDraft, cancelOpening, openingOf, queueSay, resendOpening, useOpening, type Opening as NewOpening } from '../newtask/opening.ts';
import { openingLine, openingTask, takesMore, type OpeningLine } from '../newtask/openingModel.ts';
import { FOLDER_REASONS } from '../newtask/model.ts';
import type { SayFile } from '../../sync/core.ts';

/** How often to request the detail again while the detail page is open (the computer stops pushing after 5 minutes without a request). */
const DETAIL_REASK_MS = 120_000;

/** How long the conversation stays as is when the task being viewed is temporarily not found */
const LOST_MS = 30_000;
/** Scrolled up this close to the top: ask the computer for an earlier page */
const OLDER_AT = 600;

/**
  * A just-sent new task: it comes in with a local id and goes straight to the real conversation page,
  * one page used from start to finish - before the computer has put it in the ledger it is held up by what was just sent (openingTask), and once opened it takes over in place, with no unmount, redraw or jump.
  * It used to draw a different simplified page in between (no composer, no menu) until both the ledger and the detail arrived, which took a while and felt bad. Other entry points still come in with the task id.
 */
/** Only say "still sending..." when the computer has been fetching images or files this long without finishing (optimistic send) */
const FETCH_SLOW_MS = 8000;

export function TaskDetailScreen({ route, navigation }: { route: any; navigation?: any }) {
  const key: string | undefined = route.params?.opening;
  const o = useOpening(key);
  const realId: string = route.params?.id || o?.taskId || '';
  // Once there is a task id, record it in the page params: going back and re-entering, and pages the app remembers, both recognize the task id
  useEffect(() => {
    if (key && realId && !route.params?.id) navigation?.setParams?.({ id: realId });
  }, [key, realId, route.params?.id, navigation]);
  // The page entered from a new task recognizes the local id, and once the task gets a real id it is still the same page (no unmount and redraw); other entry points stay one page per task
  return <TaskDetailMain key={key ?? realId} route={realId === route.params?.id ? route : { ...route, params: { ...route.params, id: realId } }} navigation={navigation} opening={o} />;
}

function TaskDetailMain({ route, navigation, opening: o }: { route: any; navigation?: any; opening?: NewOpening }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const insets = useSafeAreaInsets();
  // How much room to leave at the bottom when the keyboard is up: computed here, not with the system KeyboardAvoidingView (on the phone the whole page went blank and the composer vanished when the keyboard came up -
  // it trusts the keyboard's top edge position, which iOS reports as 0 when switching back to the app or changing input method, squashing the whole page to zero height). Only the keyboard's own height is trusted, wild reports are ignored (ui/keyboardLift.ts)
  const pageRef = React.useRef<View>(null);
  const pageBottom = React.useRef(0);
  const [lift, setLift] = useState(0);
  // Keyboard open: the bottom no longer needs room for the home indicator bar at the screen's lower edge
  const kb = lift > 0;
  // When "write your own" inside the card waiting for your decision: the composer below folds away so the keyboard sits right against the conversation and both this question and the next are visible; once writing is done and the keyboard closes it returns
  // (it used to have two text boxes stacked, with the empty one below also covering the next question). It only folds while the keyboard is really open and returns as soon as it closes, so it can never fold and not come back
  const [cardWriting, setCardWriting] = useState(false);
  const [writeTick, setWriteTick] = useState(0); // Entered a field in the card, switched field, or that field grew taller: +1 each
  const onCardWriting = React.useCallback((on: boolean) => {
    setCardWriting(on);
    if (on) setWriteTick((n) => n + 1);
  }, []);
  const [kbShown, setKbShown] = useState(false); // Android: whether the keyboard is open (on iOS see lift above)
  useEffect(() => {
    if (Platform.OS === 'ios') return;
    const subs = [Keyboard.addListener('keyboardDidShow', () => setKbShown(true)), Keyboard.addListener('keyboardDidHide', () => setKbShown(false))];
    return () => subs.forEach((x) => x.remove());
  }, []);
  const dockAway = cardWriting && (kb || kbShown);
  // The page's bottom spacing changing as the composer folds and returns does not count as "new activity arrived"
  const dockMovedAt = React.useRef(0);
  const dockWas = React.useRef(dockAway);
  if (dockWas.current !== dockAway) {
    dockWas.current = dockAway;
    dockMovedAt.current = Date.now();
  }
  useEffect(() => {
    if (Platform.OS !== 'ios') return;
    const move = (e: KeyboardEvent, hide = false) => {
      const win = Dimensions.get('window').height;
      const next = hide ? 0 : keyboardLift(e?.endCoordinates, win, pageBottom.current || win);
      if (next === null) return;
      setLift((was) => {
        if (was === next) return was;
        if (e?.duration) LayoutAnimation.configureNext({ duration: e.duration, update: { duration: e.duration, type: LayoutAnimation.Types.keyboard } });
        return next;
      });
    };
    const subs = [
      Keyboard.addListener('keyboardWillShow', (e) => move(e)),
      Keyboard.addListener('keyboardWillChangeFrame', (e) => move(e)),
      Keyboard.addListener('keyboardWillHide', (e) => move(e, true)),
    ];
    return () => subs.forEach((x) => x.remove());
  }, []);
  const id: string = route.params?.id ?? '';
  // Opened and seen: the "has a result" entry for this task in the notification centre clears itself
  useEffect(() => noteTaskOpened(id), [id]);
  // Follow only this task's own stuff: activity on other tasks does not redraw this page
  const s = useSyncPick((v) => ({
    relayUp: v.relayUp,
    link: v.link,
    hush: v.hush,
    loaded: !!v.ledger,
    task: v.ledger?.tasks.find((x) => x.id === id),
    // The one needing your decision comes first: when the same task also has a "changes done" merged card, this question shows first
    card: v.ledger?.cards.find((x) => x.task_id === id && x.kind !== 'merge') ?? v.ledger?.cards.find((x) => x.task_id === id),
    mergeInCopy: !!v.ledger?.cards.some((x) => x.task_id === id && x.kind === 'merge' && (x as { in_copy?: boolean }).in_copy === true),
    pcv: computerOf(v, id || o?.projectId || ''), // With several computers connected, judge online or not by the one this task is on; for a new task without an id, by the one the chosen project is on
    lastSeenPc: v.lastSeenPc,
    offlineLabel: v.offlineLabel,
    minute: Math.floor(Date.now() / 60_000),
    // Branched off: a row in "..." reads "Branched off from "X"" and a row "N branched off from here";
    // and under the top bar a fixed row "↳ Branched off from "X" ›" that goes back up one level when tapped
    ...splitOf(id, v.ledger?.tasks ?? []),
  }));
  // The task being viewed is temporarily not found in the ledger (reconnecting, the seconds while pages are filled in): the conversation stays, and only after 30 seconds without finding it does it say it is gone
  // (before, the whole page flashed "window not open")
  // On the render where it is not found keep laying out the previous copy (waiting for an effect to set it would flash one frame of "gone" first)
  const lastTask = React.useRef<Task | undefined>(undefined);
  const [lost, setLost] = useState(false);
  if (s.task) lastTask.current = s.task;
  useEffect(() => {
    if (s.task || !lastTask.current) return setLost(false);
    const timer = setTimeout(() => setLost(true), LOST_MS);
    return () => clearTimeout(timer);
  }, [!!s.task]); // eslint-disable-line react-hooks/exhaustive-deps
  // After the app was killed by the system and reopened, going straight back to this conversation (nav/keep.ts): for the first 30 seconds, while the ledger is not yet filled in, write "connecting", not "already gone"
  const [waiting, setWaiting] = useState(!!route.params?.back);
  useEffect(() => {
    if (!waiting) return;
    const timer = setTimeout(() => setWaiting(false), LOST_MS);
    return () => clearTimeout(timer);
  }, [waiting]);
  // A new task has been sent but the computer has not put it in the ledger yet: this page first uses what was just sent as the task, and swaps in the real one once it is in the ledger
  const fresh = !!o && !s.task && !lastTask.current;
  const freshLabel = o?.model ? (s.pcv?.computer?.models ?? []).find((x) => x.id === o.model || x.model === o.model)?.label : undefined;
  const freshTask = useMemo(() => (fresh && o ? openingTask(o, freshLabel) : undefined), [fresh, o, freshLabel]);
  const task = s.task ?? freshTask ?? (lost ? undefined : lastTask.current);
  // Which situation the "opening" moment is in (spinning, still sending, offline waiting to come online, not delivered, cannot open)
  const openPhase = useSendPhase(o?.msgId ?? null, o?.sentAt ?? 0, o?.projectId ?? '');
  const what: OpeningLine | null = fresh && o ? openingLine(o, openPhase) : null;
  // Only counts as seen when this page is really in front of you: while viewing this page with the app in the foreground, the blue "new result" dot is cleared on open,
  // or when it finishes another turn while open. Underneath other pages, the app in the background, or the item an iPad right column opened by itself (auto) do not count,
  // otherwise unseen ones would be quietly counted as seen.
  const hasNew = !!s.task?.unseen;
  const looking = useIsFocused();
  const [front, setFront] = useState(AppState.currentState === 'active');
  useEffect(() => {
    const sub = AppState.addEventListener('change', (st) => setFront(st === 'active'));
    return () => sub.remove();
  }, []);
  const auto = !!route.params?.auto;
  useEffect(() => {
    if (hasNew && looking && front && !auto) setSeen(id);
  }, [hasNew, looking, front, auto, id]);
  const pcv = s.pcv;
  const pcOnline = pcv?.online ?? false;
  const used = task ? usageLine(task, tr) : undefined;
  const lastSeenPc = pcv?.connecting || pcv?.unsure ? 0 : (pcv?.lastSeen ?? 0); // Still connecting, or the phone itself is offline so it cannot tell: do not count as offline
  const detail = useTaskDetail(id);
  // Claude speaks for the first time this turn (the first chunk of streamed text, or the first sentence this turn): a light "tap", only while this page is in front and the app in the foreground (buzz.ts)
  const opened = spokeIn(detail);
  // Only start recognizing once the computer's copy has arrived (the one with a sequence number is what the computer just sent): the old conversation stored on the phone is shown first and the computer's new copy arrives after, and that does not count as "just spoke"
  const loaded = typeof detail?.seq === 'number';
  const openedSeen = React.useRef<string | null | undefined>(undefined);
  useEffect(() => {
    if (!loaded) return;
    const r = firstWords(openedSeen.current, opened);
    openedSeen.current = r.seen;
    if (r.buzz && looking && front) haptic('pick');
  }, [opened, loaded, looking, front]);
  // If you leave halfway through writing and come back it is still there
  // A new task without an id yet is recorded under the local id first, and once it has an id this line follows it (what you were writing is not lost)
  const draftKey = `say:${id || o?.key || ''}`;
  const draftWas = React.useRef(draftKey);
  if (draftWas.current !== draftKey) {
    moveDraft(draftWas.current, draftKey);
    moveDraft(markKey(draftWas.current), markKey(draftKey)); // Who this line is for moves along with this line
    draftWas.current = draftKey;
  }
  const [draft, setDraft] = useDraft(draftKey, '', (x) => !x);
  // Sent from this phone and not yet drawn from the computer's copy: kept in the sync layer, so leaving the page or sending the app to the background and back still has it
  const mine = useOutbox(id);
  // Images you sent yourself (kept on the phone for 30 days)
  const myPics = useSentPics(id);
  const [stopId, setStopId] = useState<string | null>(null);
  const [stopAt, setStopAt] = useState(0);
  // Stopped: the "Stop" button used to vanish immediately once the window stopped; keep it for a second showing the green tick "window received"
  const stopSt = useSendStatus(stopId);
  // No ack within 5 seconds shows "still sending"; it only counts as not delivered when the line is broken or there is no ack after 30 seconds
  const stopPhase = useSendPhase(stopId, stopAt, id);
  const stopOk = stopSt?.kind === 'done' && (stopSt.result.outcome === 'stopped' || stopSt.result.outcome === 'not_running');
  // Keep the frame where it stopped (waiting for an effect would flash one frame without the button), release after one second
  const [holdDoneFor, setHoldDoneFor] = useState<string | null>(null);
  // Also keep it while still waiting for the result of "stop" (the computer often reports the task is no longer running first with the result arriving later, leaving one empty frame in between)
  const stopPending = !!stopId && !!stopSt && stopSt.kind !== 'done' && stopPhase !== 'expired' && stopPhase !== 'failed';
  const stopHold = (stopOk && holdDoneFor !== stopId) || stopPending;
  // Not stopped (the computer replied failed) or expired without delivery: the button shakes lightly and a red line above says what to do
  const stopBad = !!stopId && ((stopSt?.kind === 'done' && !stopOk) || stopPhase === 'expired' || stopPhase === 'failed');
  useEffect(() => {
    if (!stopOk) return;
    const timer = setTimeout(() => setHoldDoneFor(stopId), DELIVERED_HOLD_MS);
    return () => clearTimeout(timer);
  }, [stopOk, stopId]);
  const [sheet, setSheet] = useState(false); // The "More" sheet
  const [attach, setAttach] = useState<AttachFrom | null>(null); // Which item in the "+" menu was tapped
  // Images and files pending above the composer: once picked they upload in the background first, and go along with the text when "Send" is tapped
  const [picked, setPicked] = useState<Picked[]>([]);
  // Switching model or depth: tapping "⌄" turns into a spinner that stops when the computer replies; a line pops up if it was not switched or not delivered
  const [modelMsg, setModelMsg] = useState<string | null>(null);
  const modelSt = useSendStatus(modelMsg);
  const modelBusy = !!modelMsg && modelSt?.kind !== 'done' && modelSt?.kind !== 'expired';
  // Window not open: ask first "continue in the background?" before sending
  // Writing by voice: if the server has no speech configured the microphone does not show. Tapping the microphone records, the text goes into the input box first and is sent after you have looked at it
  const voiceCfg = useVoiceConfig();
  useVoicePrefs();
  const myClips = useClips(id); // Ones sent earlier by "hold to talk" can still be replayed in the bubble, and are gone after 30 days
  const [voiceSheet, setVoiceSheet] = useState<null | 'intro' | 'perm'>(null);
  const spoke = React.useRef(false); // The box contains spoken text: when sending, tell the computer this line came from speech (written in the activity log)
  const [toast, showToast] = useToast();
  // Always opens at the last item (next to the composer), plans in full and long changes too
  // (it used to stop long plans and changes at the start of the card, and the lower spot did not remember where it had scrolled to, so sometimes it went to the end and sometimes to the start); when it is at the bottom, new activity follows downward
  // Branched off: a fixed row under the top bar, with the content starting below it
  const barH = BAR_H + (s.fromName ? UNDER_H : 0);
  const scrollRef = React.useRef<ScrollView>(null);
  const landed = React.useRef(false);
  // Pinned to the very bottom: pinned on open, just after sending, and after tapping "new activity"; only released when the person drags. While pinned, whatever the content does it sticks to the last item, does not shift by "the line being viewed", and does not ask for earlier ones
  const pinned = React.useRef(true);
  const landedAt = React.useRef(0);
  // When content changes the line being viewed does not move, and the page is never left outside the content; when pinned to the bottom it only clamps, never shifts
  const keep = useKeepPlace(scrollRef, { top: insets.top + barH, nearTop: -1, hold: () => !landed.current || pinned.current });
  const atBottom = React.useRef(true);
  const viewH = React.useRef(0);
  // How tall the content was last time and when it last followed to the bottom: when the content gets shorter it does not scroll, only when it grows does it push down, and several in a row merge into one
  const contentH = React.useRef(0);
  // The first and last items of the conversation when the content last grew taller: only when the front changes is it an earlier page attached while scrolling up, which shows no "new activity"
  const firstKey = React.useRef<string | undefined>(undefined);
  const lastKey = React.useRef<string | undefined>(undefined);
  const followAt = React.useRef(0);
  // New activity arrives while scrolled up: "New activity ↓" at the bottom right
  const [newBelow, setNewBelow] = useState(false);
  // The window was stopped on the computer: the line just sent was not delivered
  const [stoppedSay, setStoppedSay] = useState<string | null>(null);
  const [forkId, setForkId] = useState<string | null>(null);
  // Height of the bottom block: leave the same space at the bottom of the page so it can still be scrolled to however tall the decision bar is
  const [bottomH, setBottomH] = useState(140);
  const bottomNow = React.useRef(bottomH);
  bottomNow.current = bottomH;
  const forkSt = useSendStatus(forkId);
  // The last reported position (when pinned, to see whether the person scrolled up)
  const scrollY = React.useRef(0);
  const animatingUntil = React.useRef(0); // Until when the smooth scroll-to-bottom animation runs: before then, not being at the bottom does not count
  // "Write your own" in a card with the keyboard open: the field being written must appear above the keyboard (simulator: while scrolled up, tapping "none of these, write your own"
  // put that field under the keyboard, so the typed text could not be seen). Only nudge up when it is covered, do nothing if visible; measure after the keyboard finishes rising
  useEffect(() => {
    if (!dockAway) return;
    const timer = setTimeout(() => {
      const box = TextInput.State.currentlyFocusedInput() as unknown as { measureInWindow?: (f: (x: number, y: number, w: number, h: number) => void) => void } | null;
      const page = scrollRef.current as unknown as { measureInWindow?: (f: (x: number, y: number, w: number, h: number) => void) => void } | null;
      if (!box?.measureInWindow || !page?.measureInWindow) return;
      box.measureInWindow((_x, y, _w, h) =>
        page.measureInWindow!((_px, py, _pw, ph) => {
          const over = y + h + 12 - (py + ph - bottomNow.current); // What the strip at the very bottom of the page (the fading blank, "Running") covers also counts as covered
          if (h > 0 && ph > 0 && over > 0) scrollRef.current?.scrollTo({ y: scrollY.current + over, animated: true });
        }),
      );
    }, 350);
    return () => clearTimeout(timer);
  }, [dockAway, writeTick]);
  // Scroll to the last item, and tell "the line being viewed does not move" where it is now (before it was not told, so it thought it was still at the top, and the next content change dragged the page back to the start)
  const toEnd = (animated: boolean, content = contentH.current) => {
    scrollRef.current?.scrollToEnd({ animated });
    keep.moved(Math.max(0, content - viewH.current));
    atBottom.current = true;
    if (animated) animatingUntil.current = Date.now() + STICK_AGAIN_ANIMATED_MS[0];
  };
  // Stick to the bottom once on the spot and again a few frames later (stick.ts): the system's "scroll to end" sometimes scrolls by an old height that has not yet been installed, so the first open stopped at the top
  const stick = React.useRef<Stick | null>(null);
  const toEndRef = React.useRef(toEnd);
  toEndRef.current = toEnd;
  const later = (fn: () => void, ms: number) => {
    if (ms === 0) {
      const f = requestAnimationFrame(fn);
      return () => cancelAnimationFrame(f);
    }
    const timer = setTimeout(fn, ms);
    return () => clearTimeout(timer);
  };
  if (!stick.current) {
    stick.current = makeStick({
      toEnd: (animated) => toEndRef.current(animated),
      pinned: () => pinned.current,
      later,
    });
  }
  useEffect(() => () => stick.current?.stop(), []);
  const stickToEnd = (animated = false) => stick.current?.now(animated);

  // A card that asks several questions and does not fit one screen: on open (or when it has just arrived while viewing the very bottom) it stops at the start of the card, the first question, not stuck to the last question at the bottom.
  // A card only parks once: afterwards answering, or opening "write your own" and the card growing, do not move it again.
  // After parking it releases the bottom pin, otherwise the next content change would drag it back to the last question; it also tops up a few frames later like bottom-pinning (the system scrolling by an old height happens here too, stick.ts)
  const partsBox = React.useRef<{ id: string; y: number; h: number } | null>(null);
  const partsLanded = React.useRef<string | null>(null);
  // Which card's start it really parked on (those that fit and still stick to the bottom do not count): while parked on it, content growing taller shows no "new activity" (simulator: when the detail arrived and the page grew longer, one showed by mistake)
  const parkedOn = React.useRef<string | null>(null);
  const holdCardUntil = React.useRef(0);
  const parked = () => !!parkedOn.current && partsBox.current?.id === parkedOn.current;
  const holdingCard = () => parked() && Date.now() < holdCardUntil.current;
  const toCardTop = () => {
    const p = partsBox.current;
    if (!p) return;
    const y = Math.max(0, p.y - (insets.top + barH) - 12);
    scrollRef.current?.scrollTo({ y, animated: false });
    keep.moved(y);
    atBottom.current = false;
  };
  const toCardTopRef = React.useRef(toCardTop);
  toCardTopRef.current = toCardTop;
  const cardStick = React.useRef<Stick | null>(null);
  if (!cardStick.current) cardStick.current = makeStick({ toEnd: () => toCardTopRef.current(), pinned: () => holdingCard(), later });
  useEffect(() => () => cardStick.current?.stop(), []);
  const landOnParts = () => {
    const p = partsBox.current;
    // Also park while the detail is still on the way: a card laid out first goes straight to its start, not to the last question first and jumping up after the detail arrives (seen jumping in the simulator)
    if (!p || !viewH.current || partsLanded.current === p.id) return;
    partsLanded.current = p.id;
    if (landed.current && !pinned.current && !atBottom.current) return; // The person is scrolled up looking: do not drag over
    // When stuck to the very bottom the card's start is also on screen: stay stuck to the bottom as before
    if (p.h + bottomH + 4 <= viewH.current - (insets.top + barH) - 12) return;
    pinned.current = false;
    stick.current?.stop();
    parkedOn.current = p.id;
    holdCardUntil.current = Date.now() + 1500;
    cardStick.current?.now();
  };
  const landOnPartsRef = React.useRef(landOnParts);
  landOnPartsRef.current = landOnParts;
  const now = Date.now();

  // On open and after reconnecting, request a detail; while open request again every 2 minutes (with a sequence number, the computer replies with just one empty increment), and after 5 minutes without a request the computer treats the page as closed and stops pushing
  useEffect(() => {
    if (!id || !s.relayUp) return;
    sync.requestDetail(id);
    const timer = setInterval(() => sync.requestDetail(id), DETAIL_REASK_MS);
    // Back from the background: the computer may already have treated this page as closed, so request again right away
    const sub = AppState.addEventListener('change', (st) => {
      if (st === 'active') sync.requestDetail(id);
    });
    return () => {
      clearInterval(timer);
      sub.remove();
    };
  }, [id, s.relayUp]);

  // Model switched (or not switched): the line in the conversation is in the detail, request one more
  const modelStamp = `${task?.model_at ?? ''}|${task?.model_failed?.at ?? ''}`;
  useEffect(() => {
    if (id && s.relayUp && modelStamp !== '|') sync.requestDetail(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [modelStamp]);

  useEffect(() => {
    if (!modelMsg) return;
    const out = modelSt?.kind === 'done' ? modelSt.result.outcome : undefined;
    if (out && out !== 'applied') showToast(tr(out === 'unknown_model' ? 'modelEffort.unknown' : 'modelEffort.pcFailed'));
    else if (modelSt?.kind === 'expired') showToast(tr('modelEffort.failedSend'));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [modelSt?.kind, modelMsg]);

  const dict = useDictation({
    keep: true,
    gate: () => voiceGate({ consented: voicePrefs.consented(), showIntro: () => setVoiceSheet('intro'), showPerm: () => setVoiceSheet('perm') }),
    onText: (said) => {
      spoke.current = true;
      setDraft((cur) => joinSaid(cur, said));
    },
    onNote: (k) => showToast(tr(k)),
  });
  const onMic = () => (Keyboard.dismiss(), dict.start());
  const onIntroOk = async () => {
    setVoiceSheet(null);
    await voicePrefs.setConsented(true);
    setTimeout(dict.start, 350); // Start recording after that explanation closes (if no permission has been given, the system asks)
  };

  const stopped = task?.window === 'stopped';
  const closed = task?.window === 'closed' || task?.window === 'collapsed';
  const models = pcv?.computer?.models ?? [];
  const commands = pcv?.computer?.commands;

  // The iPad two-column right column has no back
  const inPane = !navigation?.setOptions;
  const onBack = inPane ? undefined : () => navigation?.goBack?.();

  // "Continue in a separate copy" opened: go into the newly opened copy
  useEffect(() => {
    if (forkSt?.kind === 'done' && forkSt.result.outcome === 'started' && forkSt.result.task_id) {
      const pc = id.includes('::') ? id.slice(0, id.indexOf('::') + 2) : '';
      navigation?.replace?.('TaskDetail', { id: pc + forkSt.result.task_id, from: route.params?.from });
    }
  }, [forkSt, id, navigation, route.params?.from]);

  const rawCard = s.card;
  // The computer says this task is done in a separate copy (in_copy on the task; an old computer carries it only on the merged card)
  const inCopy = task?.in_copy === true || s.mergeInCopy;
  const card: CardView | null = useMemo(() => {
    if (!rawCard) return null;
    const v = cardViewOf(rawCard, task ? [task] : [], now, tr);
    // On the detail page the plan is also answered here (on Pane the plan card takes only one row, you have to tap in)
    if (rawCard.kind === 'plan') {
      return { ...v, inline: true, choices: [{ id: 'reject', label: tr('detail.rejectWithReason'), primary: false }, { id: 'approve', label: tr('pane.approve'), primary: true }] };
    }
    // With many changes, change the files: the page body is the full changes, and the decision bar holds only buttons
    if (rawCard.kind === 'permission' && !v.inline) {
      const choices = ((rawCard as any).choices as string[]).filter((x) => x === 'deny' || x === 'allow').sort((a) => (a === 'deny' ? -1 : 1));
      return { ...v, inline: true, choices: choices.map((c, i) => ({ id: c, label: tr(`pane.${c}`), primary: i === choices.length - 1 })) };
    }
    return v;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rawCard, task, s.minute, tr]);
  // Answered on this phone and just removed from the ledger: the decision bar stays to finish showing "window received", then swaps back to the composer
  const [leaving, setLeaving] = useState<CardView | null>(null);
  const lastCard = React.useRef<CardView | null>(null);
  // Only keep the card that was drawn on the conversation page (a "window asks you" with no buttons and an empty card are not drawn, so are not kept either)
  const shown = shownCard(card, rawCard);
  useEffect(() => {
    const was = lastCard.current;
    if (was && !card && sync.removedReason(was.id) === 'answered_on_phone') setLeaving(was);
    if (card) setLeaving(null);
    lastCard.current = shown;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [card, shown?.id]);
  // Keep the frame where it was removed (the effect only sets leaving on the next frame): otherwise the decision bar would first become the composer and then return as a new card, and the green tick could not show
  const justLeft = !card && lastCard.current && sync.removedReason(lastCard.current.id) === 'answered_on_phone' ? lastCard.current : null;
  // The card that said "finished" itself is recorded here: a card answered in the composer has no green tick to show, it says finished first and the page records leaving afterwards,
  // which used to leave an empty shell with only the four characters "window asks you"
  const [goneId, setGoneId] = useState<string | null>(null);
  const barCard = barCardOf(card, rawCard, leaving ?? justLeft, goneId);
  // After that card is answered and collapses, replaced by another: the measured position is discarded (with no card nobody measures, and if not cleared it would stay treated as parked on that card and show no "new activity")
  if (partsBox.current && partsBox.current.id !== barCard?.id) partsBox.current = null;

  const planText = rawCard?.kind === 'plan' && typeof (rawCard as any).text === 'string' ? ((rawCard as any).text as string) : null;
  const bigDiff = rawCard?.kind === 'permission' && (rawCard as Extract<Card, { kind: 'permission' }>).diff && !cardView(rawCard, [], now, tr).inline ? (rawCard as any).diff : null;

  // The conversation (up to a hundred or so sentences and a hundred-plus steps) yields to taps while drawing: the page is pushed out first and buttons respond first, and if someone taps while the conversation is half drawn that tap is handled first
  // It only recomputes and redraws when it itself changes; typing and ticking seconds do not touch it
  // When the computer pushes an identical detail, keep using the original copy (no redraw if the content is unchanged)
  const kept = React.useRef<TaskDetail | null | undefined>(undefined);
  const steady = (kept.current = keepSame(kept.current, detail));
  const talk = useDeferredValue<TaskDetail | null | undefined>(steady, null); // Empty on the first frame (passing undefined is the same as not passing and it would draw everything at once)
  const busyTask = !!task?.busy;
  const windowNow = task?.window;
  const listNow = task?.checklist;
  const turnAt = task?.last_turn_at;
  // Which one on the phone each image you sent in the conversation is (by each image's own id, not by file name): matched ones use the local copy directly
  const picMatch = useMemo(() => matchPics(talk?.messages ?? [], myPics), [talk, myPics]);
  // An image sent alone is placed at the moment "Send" was tapped (the computer records the moment the image finished uploading, by which time the window had done several steps this turn, and the image would sit after those steps)
  const placeAt = useMemo(() => picPlaces(picMatch, myPics), [picMatch, myPics]);
  const timeline = useMemo(
    () => buildTimeline(talk ?? undefined, windowNow ? { busy: busyTask, window: windowNow, checklist: listNow, last_turn_at: turnAt } : undefined, placeAt),
    [talk, busyTask, windowNow, listNow, turnAt, placeAt],
  );
  const keys = useMemo(() => itemKeys(timeline), [timeline]);
  // What time each conversation row is: what you just sent and what people said are interleaved by it
  const rowTimes = useMemo(() => timeline.map((it) => itemAt(it, placeAt)), [timeline, placeAt]);
  // The text it is writing (streamed as it goes): only present while the task is busy and the computer has reported it; one identical to the last sentence (that sentence is already in the conversation) is not drawn again
  const liveText = busyTask && talk?.live?.phase === 'writing' ? talk.live.text?.trim() : undefined;
  const lastSaid = talk?.messages?.at(-1);
  const liveNow = liveText && !(lastSaid?.who === 'claude' && lastSaid.text.trim() === liveText) ? liveText : undefined;
  // After it finishes, that sentence enters the conversation a second or two late: in between it stays as is, and is only withdrawn once Claude has one more sentence in the conversation (timeline.ts holdLive)
  const lastClaude = useMemo(() => {
    const all = talk?.messages ?? [];
    for (let i = all.length - 1; i >= 0; i--) {
      const m = all[i];
      if (m?.who === 'claude') return `${m.at}|${m.text.length}`;
    }
    return '';
  }, [talk]);
  const heldLive = React.useRef<HeldLive | undefined>(undefined);
  const liveKept = (heldLive.current = holdLive(heldLive.current, liveNow, lastClaude, Date.now()));
  const liveWords = liveKept?.text;
  const [, dropHeld] = useState(0);
  const holding = !!liveKept && !liveNow;
  useEffect(() => {
    if (!holding) return;
    const timer = setTimeout(() => dropHeld((n) => n + 1), LIVE_HOLD_MS + 50);
    return () => clearTimeout(timer);
  }, [holding, liveWords]);
  // Images drawn by Claude: the latest few are drawn directly, earlier ones are drawn only when tapped (Drawing.tsx)
  const liveDrawn = useMemo(() => liveDrawings(timeline, LIVE_DRAWINGS), [timeline]);
  const openDiff = useCallback(() => {
    if (task) navigation?.navigate?.('Diff', { id, name: taskTitle(task, tr) });
  }, [navigation, id, task, tr]);

  // Local bubbles still to draw: the ones whose computer copy has not yet been drawn in talk
  const shownMsgs = talk?.messages;
  // The first sentence and images of a new task (opened): once the window has spoken, swap to the window's copy (the computer may have appended the images' paths after the first sentence, so the text would not match)
  const saidFirst = !!shownMsgs?.some((m) => m.who === 'you');
  const pending = useMemo(() => stillMine(mine, shownMsgs ?? []).filter((x) => !(x.opened && saidFirst)), [mine, shownMsgs, saidFirst]);
  // After each turn finishes, "Copy" and "Share" under the last paragraph; for a turn still going it only shows once the whole turn is done (the part before an interjection waits too)
  const turnStart = talk?.turn_started_at;
  const replies = useMemo(() => turnReplies(timeline, busyTask, { turnStart }), [timeline, busyTask, turnStart]);
  const picOf = useMemo(() => {
    const out = new Map<DetailMessage, { name: string; uri: string }[]>();
    for (const [m, list] of picMatch) {
      const got = list.flatMap((x) => {
        const p = myPics.find((q) => q.id === x.id);
        const uri = p && sentPics.uri(p);
        return uri ? [{ name: x.name, uri }] : [];
      });
      if (got.length) out.set(m, got);
    }
    return out;
  }, [picMatch, myPics]);
  // The computer's copy has been drawn: once the green tick has been shown it is withdrawn from the sync layer
  useEffect(() => {
    // One to one: one computer message covers only one (before, two with the same name both matched the same item, and the one still uploading was also withdrawn)
    const done = mine.filter((x) => (x.opened && saidFirst) || !pending.includes(x));
    if (!done.length) return;
    const timer = setTimeout(() => outbox.drop(id, (o) => done.includes(o)), 5000);
    return () => clearTimeout(timer);
  }, [mine, pending, id, saidFirst]);

  // People in the window: people in the window, the words and item cards interleaved in the conversation, @ in the composer, adding and moving people in "..." . With no contacts nothing extra appears
  const { projects } = useSyncPick((v) => ({ projects: v.ledger?.projects }));
  // "Revise" was tapped: the next line is telling Claude what to change
  const [editing, setEditing] = useState(false);
  const lastWords = useMemo(() => {
    const all = talk?.messages ?? [];
    const m = [...all].reverse().find((x) => x.who === 'claude' || x.who === 'you');
    return m?.who === 'claude' ? { text: m.text, at: Date.parse(m.at) } : undefined;
  }, [talk]);
  // Adding a contact pushes a separate page; after adding, going back is still on this task
  const addContact = () => navigation.navigate('AddContact');
  const peopleLoaded = usePeople((x) => x.loaded);
  const ppl = usePeopleTalk({
    task,
    onAddContact: addContact,
    navigation,
    say: showToast,
    onEdit: (draft_id) => {
      // The window was stopped on the computer and this line cannot go in: take its own page to edit
      if (stopped) return void navigation?.navigate?.('AskEdit', { draft: draft_id });
      setEditing(true);
      requestAnimationFrame(() => inputRef.current?.focus());
    },
    // The item an iPad right column opened by itself does not count as you viewing it: the count of what he has not seen is not cleared
    looking: looking && front && !auto,
    lastClaude: lastWords,
  });
  const at = usePeopleAt({ draft, setDraft, draftKey, loaded: peopleLoaded, book: ppl.roster, here: ppl.here, contacts: ppl.contacts, matters: ppl.matters });
  const board = useTyped(setDraft);
  const inkColor = useFreshInk(draft, at.inked, t.text);
  const flow = usePeopleFlow({ task, win: ppl.win, windowName: task ? taskTitle(task, tr) || task.project : '', contacts: ppl.contacts, projects: projects ?? [], here: ppl.here, menu: setSheet, onAddContact: addContact });

  // Before the "no such task" early return below: call the same hooks on every render
  const inputRef = React.useRef<TextInput>(null);
  // The "Running" shows right when send is tapped (early.ts): where the latest line sent from this phone has got to, remembering which line and when it was sent
  const lastSay = mine.length ? mine.reduce((a, b) => (b.at >= a.at ? b : a)) : null;
  const lastSt = useSendStatus(lastSay?.msgId ?? null);
  const lastPhase = useSendPhase(lastSay?.msgId ?? null, lastSay?.at ?? 0, id);
  const earlyRef = React.useRef<Early | null>(null);
  // The "Running" block does not fold and reappear between a turn finishing and background work reporting (nowBar.ts barHold): redraw once more when the held moment is up
  const bar = React.useRef<{ on: boolean; offAt: number | null }>({ on: false, offAt: null });
  const [, setBarTick] = useState(0);
  useEffect(() => {
    const at = bar.current.offAt;
    if (at === null) return;
    const timer = setTimeout(() => setBarTick((x) => x + 1), Math.max(0, at + BAR_HOLD_MS - Date.now()) + 20);
    return () => clearTimeout(timer);
  });
  if (!task) {
    return (
      <View style={[styles.center, { backgroundColor: t.grouped }]}>
        {s.loaded && !(waiting && !lastTask.current) ? <Text style={{ color: t.textSub, textAlign: 'center', paddingHorizontal: 32 }}>{tr('detail.taskGone')}</Text> : <ConnLine text={tr(s.link === 'up' ? (pcOnline ? 'pane.connGot' : 'pane.connWaiting') : s.link === 'down' ? 'pane.relayOff' : 'pane.connectingPc')} />}
        <TopBar top={insets.top} title="" onBack={onBack} />
      </View>
    );
  }

  const inWin = !!task.in_window || !!task.waiting_in_window;
  const row = statusRow(task, detail, { pcOnline, lastSeenPc, hasCard: !!card || inWin, hhmm }, tr);
  const files = detail?.changes?.files ?? [];
  const busy = task.busy && row.kind !== 'offline';
  // A just-opened new task whose window has not yet reported in (`claude --bg` first gives a short id, which becomes the full one once the window reports in): write "The computer is opening this task",
  // not "window not open" (the dozen seconds of opening the window were being taken as closed). If it has not come up after a minute, write that it is slow
  const startedMs = Date.parse(task.started_at ?? '') || 0;
  const unseen = !!task.windows?.length && task.windows.every((w) => w.length < 20);
  // A new task not yet in the ledger: by the situation at the "opening" moment; only the spinner one writes "The computer is opening this task", and cannot-open and not-delivered each write their own
  const opening = what ? what === 'opening' : unseen && pcOnline && !!startedMs && Date.now() - startedMs < 10 * 60_000 && !talk?.messages?.some((m) => m.who === 'claude');
  const openingSlow = what ? !o?.taskId && (openPhase === 'done' || openPhase === 'taken') && Date.now() - (o?.sentAt ?? 0) > 60_000 : opening && Date.now() - startedMs > 60_000;
  // When there is a "changes done" or "release" card, no separate "changes done, not merged yet" line is written; while still opening, do not write how many files changed
  const where = fresh || opening || card?.kind === 'merge' || card?.kind === 'release' ? null : whereLine(task, files.length, inCopy, tr);
  const offline = !pcOnline && lastSeenPc > 0;
  // The new task's first sentence and images are still the phone's copy: until the computer gives an id draw what was just sent directly, and once there is an id record it in "what I sent" and keep drawing, swapping to the window's copy when it arrives.
  // Once the conversation already has content, stop drawing (a task opened from Today has no "what I sent" entry, and this is how it gets withdrawn)
  const firstHere = !!o && !mine.some((x) => x.opened) && !(shownMsgs?.length ?? 0) && (fresh || !saidFirst);
  const firstMine = firstHere || pending.some((x) => x.opened);
  // Still opening, no id yet: lines written now are queued on the phone first; if it is known it cannot open they are not withdrawn
  const preId = fresh && !!o && !id;
  // The time row above the first line: while the conversation is still empty, write what time it was sent, centred like other lines in the conversation (once the computer's copy arrives the conversation writes it itself)
  const firstAt = firstHere && o ? o.at : pending.find((x) => x.opened)?.at;
  const firstMark = firstAt && !(shownMsgs?.length ?? 0) ? timeMarks([{ kind: 'message', m: { who: 'you', via: 'phone', text: '', at: new Date(firstAt).toISOString() }, index: 0 }], Date.now(), tr)[0] : undefined;
  const canQueue = preId && !!what && takesMore(what);
  // "Running" shows right when send is tapped: when the latest line is sent and the computer has not started moving,
  // the bottom row is drawn as if running, timing from the tap on send, with a stop button at the bottom right; if the computer says it is busy it follows the computer and takes over in place. If not moving after 20 seconds, grey text says which step it is stuck at,
  // not delivered, rejected, expired or computer offline are not drawn (the red line and button under that line stay as before). The grey line "The computer is opening this task" no longer appears on its own
  // The computer says it is really running (window open and busy); when the window is stopped or collapsed the computer may also mark it busy first (waking it), which does not count as really moving
  const away = closed || stopped;
  const running = !fresh && busy && !away;
  // Lines you sent whose computer copy has not arrived: once sent they stay in the conversation at the position they were sent, looking normal, with what Claude says later placed below them
  // (replacing the small strip above the composer). Ones not yet handed in get a faded line below,
  // and the last one gets "Send now" (queued.ts, MyBubble)
  const placed = placeOf(pending, rowTimes);
  // People's words and item cards are interleaved: ordered by time together with the lines you just sent that have not arrived yet
  const woven = weave(inSight(ppl.extras, rowTimes, !!detail?.earlier), rowTimes, timeline.map((it) => it.kind === 'message' && it.m.who === 'you'));
  // At the same spot there are also lines you just sent whose computer copy has not arrived: earlier than them go in front, later ones behind
  const aside = (others: Extra[] | undefined, mineNow: Outgoing[] | undefined, after: boolean) =>
    others?.filter((x) => (!!mineNow?.length && x.at > mineNow[0].at) === after).map((x) => <View key={x.key} style={styles.row}>{x.node}</View>);
  const nowFor = sendNowFor(pending);
  const bubble = (x: Outgoing) => (
    <MyBubble key={x.msgId ?? `${x.at}`} say={x} taskId={id} away={closed} sendNow={x === nowFor} quiet={!!early && x === lastSay && (earlyStep === 'wake' || earlyStep === 'hand')} onStopped={() => setStoppedSay((cur) => cur ?? x.text)} onSayAgain={(text, resume) => (x.run ? doRun(x.run) : doSay(text, resume ? { resume: true } : {}))} onFileAgain={fileAgain} />
  );
  const firstOpen = !!o && (fresh || firstHere);
  const sayKey = lastSay ? (lastSay.opened ? 'first' : `${lastSay.at}`) : firstOpen ? 'first' : null;
  const saidByClaude = detail ? (detail.messages ?? []).filter((m) => m.who === 'claude').map((m) => Date.parse(m.at)) : null;
  earlyRef.current = nextEarly(earlyRef.current, {
    key: sayKey,
    at: lastSay ? lastSay.at : (o?.at ?? 0),
    turnDone: detail?.turn_done_at ?? null,
    claude: saidByClaude,
    stopAt,
    running,
    now,
  });
  const earlyStep: EarlyStep = offline || !pcOnline
    ? 'off'
    : lastSay
      ? !pending.includes(lastSay)
        ? 'start' // The computer's copy has arrived: the window took it
        : sayStep(lastSay, lastSt, lastPhase, away)
      : firstOpen
        ? fresh ? openingStep(what, openPhase) : 'open'
        : o && !saidByClaude?.length
          ? 'open'
          : 'start';
  const early = earlyView(earlyRef.current, earlyStep, running, now) ? { from: earlyRef.current!.from, step: earlyStep, running } : null;
  // The "Running" block: fixed above the composer, two lines high when shown. For a new task not yet in the ledger the "busy" is assembled by the phone itself,
  // so it is only the row drawn ahead; it does not show when it cannot open or was not delivered; it also does not show when the first line cannot be written (the computer marks busy first when the window is collapsed), to avoid an empty block
  const barNow = barShows({ running, early: !!early, card: !!barCard, inWindow: inWin, offline, line: !!early || heartbeat(detail, task, now, tr) !== null });
  const held = barHold({ shows: barNow, gap: !barCard && !inWin && !offline && !away, was: bar.current.on, offAt: bar.current.offAt, now: Date.now() });
  bar.current = { on: held.on, offAt: held.offAt };
  const nowOn = held.on;
  // Not opening it: the stop on the right means this during this time. Back to the composer page with both text and images intact
  const backToEdit = (cancel: boolean) => {
    if (!o) return;
    if (cancel) cancelOpening(o.key);
    else backToDraft(o.key);
    navigation?.goBack?.();
    navigation?.navigate?.('NewTask', o.daily ? { daily: o.daily, text: o.text, projectId: o.projectId } : undefined);
  };

  const doSay = (text: string, opts: { resume?: boolean; files?: SayFile[]; at?: number } = {}): string | null => {
    // Send first then record: recorded in the sync layer, so it is still there after leaving this page
    const msgId = sync.say(id, text, { ...(opts.resume ? { resume: true } : {}), ...(opts.files ? { files: opts.files } : {}), ...(spoke.current ? { input: 'voice' as const } : {}) });
    spoke.current = false;
    outbox.add(id, { msgId, text, at: opts.at ?? Date.now(), ...(opts.resume ? { resume: true } : {}) });
    return msgId;
  };
  // "Run" tapped in a reply: sent the same way as sending a line, the line "! command" appears in the conversation on the spot, and the later states and the wordings for failed delivery all follow sending a line
  const doRun = (command: string): string | null => {
    const msgId = sync.run(id, command);
    outbox.add(id, { msgId, text: `! ${command}`, at: Date.now(), run: command });
    return msgId;
  };
  // When it is parked on a question for you, text typed below is the answer: a question - treated as an answer you wrote yourself; whether to allow - denied,
  // and this line is handed to it; a plan - sent back, and this line is the reason. It goes into the window right away, the card collapses, and your words are at the bottom. Other cards, or no card, send as usual
  // The "go back to the computer to do it" card does not count: text written below is sent to the window as usual, and the card clears itself once it is done on the computer and the next turn begins
  const typedFor = card && card.inline && !card.atComputer && (card.kind === 'question' ? (card.parts?.length ?? 1) === 1 : card.choices.some((c) => c.id === 'deny' || c.id === 'reject')) ? card : null;
  const typedAnswer = (text: string): boolean => {
    if (!typedFor) return false;
    const msgId =
      typedFor.kind === 'question'
        ? sync.answer(typedFor.id, `text:${text}`)
        : sync.answer(typedFor.id, typedFor.choices.some((c) => c.id === 'deny') ? 'deny' : 'reject', text);
    outbox.add(id, { msgId, text, at: Date.now(), answer: true });
    return true;
  };
  // Images or files failed to send: this one is withdrawn, and the same file is uploaded again and handed in again
  const fileAgain = (o: Outgoing) => {
    const f = o.file;
    if (!f?.uri) return;
    outbox.drop(id, (x) => x.at === o.at);
    sendPicked(id, sync.coreOf(id), splitQid(id).id, { uri: f.uri, name: f.name, mime: f.mime, kind: f.kind, size: f.size ?? 0 }, fileIo, Date.now(), compressVideo);
  };
  // Sent: the keyboard closes, to watch the whole screen for its reply (both iPhone and iPad); tapping the input box returns to continue speaking.
  // What was just sent is at the very bottom next to the composer: also pulled back when scrolled up (optimistic send). A closed window asks about resuming first and ones not sent do not go this way, and the text stays in the box
  const sentNow = () => {
    board.sent();
    Keyboard.dismiss();
    pinned.current = true;
    requestAnimationFrame(() => stickToEnd(true));
  };
  /**
      * The line starts with @ for a person in this window: sent as is to that person alone, never also handed to Claude (peopleAt.ts routeSay).
      * Returning true means this tap is fully handled (sent to him, or unsure so sent to neither and the text stays in the box), and the path handing to Claude below takes not a single step.
      * When halted (he is no longer in this window, the name is not written exactly...) it stays halted and tapping several times with unchanged text is the same; the only way to hand to Claude is the "Hand to Claude" button above.
      * What is recognized is the text in the box at this moment, not at the time the button was drawn: on a double tap the box is already empty on the second, so it neither sends again nor leaks to Claude.
   */
  const sendToPerson = (): boolean => {
    const latest = readDraft(draftKey, '');
    if (!hasAt(latest)) return latest !== draft && hasAt(draft);
    const r = at.route(latest, { opening: preId, files: picked.length > 0 });
    if (r.to === 'claude') return latest !== draft;
    if (r.to === 'stop') {
      showToast(tr({ empty: 'task.people.stopEmpty', pick: 'task.people.stopPick', wait: 'task.people.stopUnknown', opening: 'detail.openingLater' }[r.why]));
      return true;
    }
    if (r.to === 'held') {
      haptic('warn');
      at.hold(latest);
      return true;
    }
    const files = picked;
    haptic('done');
    spoke.current = false;
    setDraft('');
    setPicked([]);
    // Started uploading along the computer's path when picked: if not handed to the computer, that copy is discarded
    files.forEach((f) => dropUpload(f.uri));
    const ask_id = at.hung ?? undefined;
    if (r.text)
      void sayHere(ppl.win, r.peer, { text: r.text, ...(ask_id ? { ask_id } : {}) }).then((ok) => {
        // Not saved: put the text back in the box (if not writing something else) and say so
        if (!ok) (setDraft((x) => x || latest), showToast(tr('ask.notSaved')));
      });
    if (files.length) sendFilesHere(ppl.win, r.peer, files, ask_id);
    at.sent();
    sentNow();
    return true;
  };
  const send = () => {
    if (!sendToPerson()) toClaude();
  };
  /** "Hand to Claude" tapped while halted: only now is it really handed to it. If the text in the box is no longer the line on screen (second tap of a double tap) do nothing */
  const giveClaude = () => {
    if (!draft || readDraft(draftKey, '') !== draft) return;
    at.sent();
    toClaude();
  };
  const toClaude = () => {
    const text = draft.trim();
    if (!text && !picked.length) return;
    setEditing(false);
    // A new task without an id yet: this line is queued on the phone and appears in the conversation on the spot, handed to the window in order once the computer has opened it; if the id arrives right at this tap, send as usual
    if (preId && o) {
      if (!text) return;
      if (!queueSay(o.key, text)) {
        const tid = openingOf(o.key)?.taskId;
        if (!tid) return;
        outbox.add(tid, { msgId: sync.say(tid, text, spoke.current ? { input: 'voice' as const } : {}), text, at: Date.now() });
      }
      spoke.current = false;
      haptic('done');
      setDraft('');
      sentNow();
      return;
    }
    // The window was collapsed: no longer ask "continue in the background?" first, just call it back and continue (it kept popping up and looked like an error)
    const resume = closed && !offline;
    haptic('done');
    // Images, files and text appear together at the bottom of the conversation on the spot; when handed to the computer the text waits for the images to finish uploading and goes into the window as one item,
    // the same as sending with images on the computer (before, text went in first and images after, and Claude replied "I can't see the image")
    // Text typed to answer a card is still answered right away, with images handed in separately
    const now = Date.now();
    const raw = splitQid(id).id;
    const answered = !!text && typedAnswer(text);
    const files: SayFile[] | null = text && !answered && picked.length ? picked.map((f, i) => ({ file_id: `f${now}-${i}`, name: f.name, mime: f.mime, size: f.size })) : null;
    const sayId = files ? doSay(text, { files, at: now + picked.length, resume }) : null;
    picked.forEach((f, i) => sendPicked(id, sync.coreOf(id), files && sayId ? { task_id: raw, say_msg_id: sayId, file_id: files[i].file_id } : raw, f, fileIo, now + i, compressVideo));
    setPicked([]);
    if (text && !answered && !files) doSay(text, { resume });
    setDraft('');
    sentNow();
  };

  // The composer is always there: you can type even when something waits for your decision (any task can be talked to).
  // Usually one line high, growing as you write more; the row below from left to right is plus, microphone (only if the server has speech configured), model and thinking depth, round button.
  // The round button is always in the same place: with text it is "Send", with no text while running it is "Stop". Usage and cost are under the task name at the top, not here
  const ink = atInk(draft, at, t.accentText);
  const slash = fresh || stopped || dict.phase.kind !== 'idle' ? null : slashMatches(draft, commands, DESCRIBED_SLASH);
  const writer = (
    <View>
      {stopBad && busy && !offline ? (
        <Text style={{ color: t.redText, fontSize: txt.meta.fontSize, paddingHorizontal: 18, paddingTop: 12 }} accessibilityLiveRegion="polite">
          {tr(stopSt?.kind === 'done' ? 'detail.stopFailed' : 'detail.stopExpired')}
        </Text>
      ) : stopPhase === 'slow' && busy ? (
        <Text style={{ color: t.textSub, fontSize: txt.meta.fontSize, paddingHorizontal: 18, paddingTop: 12 }} accessibilityLiveRegion="polite">
          {tr('common.stillSending')}
        </Text>
      ) : null}
      {/* Selected images: a row of square thumbnails, tap to view large and can delete; bottom right a thin ring while uploading, red text if upload failed */}
      <PickedStrip
        files={picked}
        style={styles.files}
        mark={(f) => <UploadMark uri={f.uri} />}
        onRemove={(f) => {
          dropUpload(f.uri);
          setPicked((x) => x.filter((y) => y.uri !== f.uri));
        }}
      />
      {/* Typing "/" shows Claude's command list above the text, tap one to fill it into the composer. A new task not yet open, or a window stopped on the computer, cannot run commands, so it does not appear */}
      {slash ? <SlashList rows={slash.rows} more={slash.more} onPick={(n) => (setDraft(slashFill(n)), inputRef.current?.focus())} /> : null}
      {/* Recording, transcribing: text already in the box stays visible, and the two lines below become a waveform with a cross and tick */}
      {dict.phase.kind !== 'idle' && !draft ? null : (
        <TextInput
          editable={dict.phase.kind === 'idle'}
          // Sent to a person: the name is bold orange, with the text provided by the part inside; others as before
          value={ink ? undefined : draft}
          onChangeText={board.typed}
          // No default text normally, just the cursor; screen readers can still tell it is where to write.
          // Only when it is parked on a question for you is a line written: the typed text is the answer
          ref={inputRef}
          onFocus={() => setCardWriting(false)}
          placeholder={typedFor ? tr(typedFor.kind === 'question' ? 'detail.typeAnswer' : typedFor.kind === 'plan' ? 'detail.typeReject' : 'detail.typeDeny') : editing ? tr('ask.editWhat') : undefined}
          placeholderTextColor={t.textSub}
          multiline
          maxLength={2000}
          accessibilityLabel={tr('common.writeLabel')}
          style={[styles.input, { color: inkColor }]}
        >
          {ink}
        </TextInput>
      )}
      {dict.phase.kind !== 'idle' ? (
        <DictationBar d={dict} />
      ) : (
      <View style={styles.foot}>
        {/* New task without an id yet: images and files can only be handed over once the computer has opened it, so tapping says so (text can be written first) */}
        <AttachButton onPick={(from) => (preId ? showToast(tr('detail.openingLater')) : setAttach(from))} />
        {voiceCfg ? <ComposerIcon name="mic" else="plus" say={tr('voice.micLabel')} onPress={onMic} /> : null}
        <View style={{ flex: 1 }} />
        {models.length && at.at.kind === 'none' && !at.held ? (
          // When the line starts with @ (picking a person, speaking to a person) this spot collapses, and returns after deleting the @: where people talk to people no large model appears
          // When the computer is offline it can be viewed but not changed: the menu still shows, greyed, with the model currently in use at the top; what the computer window itself shows is not what is in use now, so the top says one line
          <ModelCorner
            corner={taskCorner(task, tr)}
            busy={modelBusy}
            // A new task not yet in the ledger: shows the one chosen on the new-task page, viewable but not changeable (change it once opened)
            items={modelMenu({ models, model: currentModelId(task, models), effort: isEffort(task.effort) ? task.effort : null, off: !pcOnline || fresh }, tr)}
            title={fresh ? tr('detail.openingLater') : !pcOnline ? (s.link === 'down' ? tr('modelEffort.notLinked') : flat(tr('modelEffort.offlineSub', { time: hhmm(lastSeenPc) }))) : task.model_window_differs ? tr('modelEffort.windowDiffers') : undefined}
            onPick={(k) => {
              if (fresh) return;
              const p = pickedModel(k);
              setModelMsg(sync.setModel(task.id, { ...(p.model ? { model: p.model } : {}), ...(p.effort ? { effort: p.effort } : {}) }));
            }}
          />
        ) : null}
        {fresh ? (
          // A new task not yet in the ledger: with no text the right side is stop, and tapping it means not opening this task and going back to the composer page; with text it is send (queued first). New lines are not accepted when it cannot open or was not delivered
          !draft.trim() && !picked.length && what && takesMore(what) ? (
            <RoundAct act="stop" say={tr('task.stop')} feel="done" onPress={() => backToEdit(true)} />
          ) : (
            <RoundAct act="send" say={tr('task.send')} disabled={(!draft.trim() && !picked.length) || (preId && !canQueue)} onPress={send} />
          )
        ) : !draft.trim() && !picked.length && ((busy && !offline) || stopHold || !!early) ? (
          <StopButton taskId={id} stopId={stopId} sentAt={stopAt} onStop={(m, at) => (setStopId(m), setStopAt(at))} showOk={stopOk && holdDoneFor !== stopId} />
        ) : (
          <RoundAct act="send" say={tr('task.send')} disabled={(!draft.trim() && !picked.length) || !!at.held || at.at.kind === 'pick' || (at.at.kind === 'to' && !at.at.text && !picked.length)} onPress={send} />
        )}
      </View>
      )}
    </View>
  );

  const title = taskTitle(task, tr) || task.project;
  const openInfo = () => (Keyboard.dismiss(), setSheet(true));
  // The row under the task name: project, total used, converted cost (too crowded in the composer, so here)
  const sub = [shortProject(task.project), task.pc_label ?? '', task.usage?.tokens ? fmtTok(task.usage.tokens) : '', used?.usd ?? ''].filter(Boolean).join('   ');
  const marks = timeMarks(timeline, now, tr, placeAt);
  const go = (to: () => void) => {
    setSheet(false);
    setTimeout(to, 350); // After the one below finishes closing, the next appears: two stacked and the system will not show it
  };
  // Go to the detail of another task: stack a layer, back returns to this one; in the iPad two columns there is no push, swap the right column's one (paneNav.replace)
  const openTask = (tid: string) => (navigation?.push ? navigation.push('TaskDetail', { id: tid, from: title }) : navigation?.replace?.('TaskDetail', { id: tid }));

  return (
    <View style={{ flex: 1, backgroundColor: t.grouped, paddingBottom: lift }}>
      {/* The bottom bar is absolutely positioned and only recognizes the bottom edge of its direct outer container: wrapping this extra layer makes it shrink with the keyboard so the bottom bar is pushed up
                    (simulator: when placed directly in the outer container, the whole composer was covered when the keyboard came up) */}
      <View ref={pageRef} style={{ flex: 1 }} onLayout={() => lift === 0 && pageRef.current?.measureInWindow((_x, y, _w, h) => (pageBottom.current = y + h))}>
      {/* Opening is the conversation: the former large title, permission pill, status card and changes list filled the first screen and have all been folded into the top bar and "More".
                    From top to bottom: what was said and done -> what it is doing now -> which step and how many files changed -> the card waiting for your decision */}
      <ScrollView
        ref={scrollRef}
        scrollEventThrottle={100}
        onLayout={(e) => {
          viewH.current = e.nativeEvent.layout.height;
          keep.onLayout(e);
          if (landed.current && pinned.current) stickToEnd(); // When pinned to the bottom, the keyboard rising and falling and the page growing taller or shorter still stick to the last item
        }}
        onScrollBeginDrag={() => {
          pinned.current = false;
          stick.current?.stop();
          holdCardUntil.current = 0;
          cardStick.current?.stop();
        }}
        // Tapping the status bar to go to the top: the person also wants to look up, so release and no longer stick to the bottom
        onScrollToTop={() => {
          pinned.current = false;
          stick.current?.stop();
          holdCardUntil.current = 0;
          cardStick.current?.stop();
        }}
        onScroll={(e) => {
          keep.onScroll(e);
          const { contentOffset, layoutMeasurement, contentSize } = e.nativeEvent;
          const lastY = scrollY.current;
          scrollY.current = contentOffset.y;
          // While pinned, position moved up a big stretch and not at the bottom: only a person can do that (the scroll up from tapping the status bar to go to top, onScrollToTop only comes after the scroll finishes) - release, do not drag back.
          // Sticking to the bottom only goes down; growing taller never makes the position smaller; when shrinking and clamped back it is already at the bottom
          if (landed.current && pinned.current && upBy(lastY, contentOffset.y) && offEnd({ y: contentOffset.y, view: layoutMeasurement.height, content: contentSize.height }, Date.now(), 0)) {
            pinned.current = false;
            stick.current?.stop();
          }
          // Pinned but not at the bottom (native installed the new height later and the bottom edge shifted): stick once more
          if (landed.current && pinned.current && offEnd({ y: contentOffset.y, view: layoutMeasurement.height, content: contentSize.height }, Date.now(), animatingUntil.current)) {
            stickToEnd();
            return;
          }
          atBottom.current = contentOffset.y + layoutMeasurement.height >= contentSize.height - 80;
          if (atBottom.current && newBelow) setNewBelow(false);
          // Scrolled up near the earliest line: ask the computer for an earlier page, attached at the front, with the line being viewed not moving
          if (landed.current && !pinned.current && contentOffset.y < OLDER_AT && detail?.earlier) sync.detailBefore(id);
        }}
        onContentSizeChange={(w, h) => {
          keep.onContentSizeChange(w, h);
          if (!talk) {
            // The detail is still on the way (a task opened for the first time): a card laid out first also sticks to the very bottom, not showing the start of the card first and then jumping down when it arrives;
            // those asking several questions that do not fit one screen park at the start of the card (landOnParts)
            contentH.current = h;
            if (holdingCard()) cardStick.current?.now();
            else stickToEnd();
            landOnPartsRef.current();
            return;
          }
          if (!landed.current) {
            // Open: stick straight to the last item, no animation
            landed.current = true;
            landedAt.current = Date.now();
            contentH.current = h;
            if (parked()) {
              // Already parked at the start of the card before the detail arrived: after the earlier conversation attaches it still parks at the start of the card, topped up a few more times
              holdCardUntil.current = Date.now() + 1500;
              cardStick.current?.now();
            } else {
              stickToEnd();
              landOnPartsRef.current(); // Several questions that do not fit one screen: park at the start of the card instead
            }
          } else if (holdingCard()) {
            // For this moment just after parking at the start of the card, when the earlier conversation and images grow taller again: still stay at the start of the card
            cardStick.current?.now();
          } else if (pinned.current || atBottom.current) {
            // Pinned or parked at the bottom: only growing taller pushes down; shrinking does not move. Stick over directly without a sliding animation (measured from a screen recording after a unified build:
            // with animation, each extra row made the checklist card at the very bottom sink twenty or thirty points first and slide back about a quarter second later, twice in 28 seconds, which was the last bit of "keeps jumping";
            // before, only the first second and a half after opening and several in a row within 300 milliseconds stuck directly)
            const grew = h > contentH.current + 1;
            if (grew) {
              followAt.current = Date.now();
              contentH.current = h;
              stickToEnd();
            }
          } else if (!parked() && h > viewH.current && h > contentH.current + 1 && !(keys[0] !== firstKey.current && keys[keys.length - 1] === lastKey.current) && !drawingResizedLately() && !cardGrewLately() && Date.now() - dockMovedAt.current > 600)
            setNewBelow(true); // Scrolled up looking: stay still and "New activity" appears below; none if one screen holds it all (iPad); an earlier page attached while scrolling up (the front changed, the last item did not) does not count as new activity; an image whose height was just measured does not count either;
          // Tapping "write your own" in a card, writing an extra line, or the composer folding and returning to push the page taller also do not count
          contentH.current = h;
          firstKey.current = keys[0];
          lastKey.current = keys[keys.length - 1];
        }}
        // Not using the system "remember where I was looking" (it overshoots and the whole screen goes white): managed here, see keepPlace.ts
        keyboardShouldPersistTaps="handled" keyboardDismissMode="interactive" contentInsetAdjustmentBehavior="never" scrollIndicatorInsets={{ top: barH, bottom: bottomH - insets.bottom }} contentContainerStyle={[styles.wrap, { paddingTop: insets.top + barH + 12, paddingBottom: bottomH + 4 }]}>
        {/* Top row: only written when there really are earlier ones - if the computer cut off a stretch it writes "N earlier lines before this", and for a task that was already open before CouchShip was installed
                        (no "first line you said") it says to look on the computer; tasks newly opened on the phone or computer write nothing, and the conversation starts from your first line */}
        {/* A just-sent new task has nothing in front of it: do not write "fetching" or "earlier ones on the computer" */}
        {/* A task from before installation: the computer reads it live from Claude's records, and if read it is laid out as usual with no "look on the computer" on top; if it cannot be read, one line says why */}
        {o && !detail?.earlier ? null : !detail ? (
          <Text style={[styles.small, { color: t.textSub, textAlign: 'center' }]}>{tr('detail.loadingDetail')}</Text>
        ) : detail.earlier ? (
          <Text style={[styles.small, { color: t.textSub, textAlign: 'center' }]}>{tr('detail.earlier', { n: detail.earlier })}</Text>
        ) : pastLine(detail.past) ? (
          <Text style={[styles.small, { color: t.textSub, textAlign: 'center' }]}>{tr(pastLine(detail.past)!)}</Text>
        ) : detail.past === 'read' ? null : !task.asked ? (
          <Text style={[styles.small, { color: t.textSub, textAlign: 'center' }]}>{tr('detail.noEarlier')}</Text>
        ) : null}
        {timeline.map((it, i) => {
          const m = it.kind === 'message' && it.m.who === 'you' ? it.m : null;
          if (it.kind === 'live') return null;
          return (
            <React.Fragment key={keys[i]}>
            {/* Lines sent before this row whose computer copy has not arrived: kept at the position they were sent */}
            {aside(woven.before.get(i), placed.before.get(i), false)}
            {placed.before.get(i)?.map(bubble)}
            {aside(woven.before.get(i), placed.before.get(i), true)}
            <View onLayout={keep.mark(keys[i])} style={styles.row}>
              {marks[i] ? <Text style={[styles.small, { color: t.textSub, textAlign: 'center', fontWeight: '500' }]}>{marks[i]}</Text> : null}
              <TimelineRow
                it={it}
                taskId={id}
                // A voice message sent from this phone: the bubble gets an extra replay row (the recording exists only on this phone); if the computer marked it voice, or it matches a recording stored on this phone, it says "text from speech"
                clip={m && m.via !== 'pc' && myClips.length ? clipForMessage(myClips, id, m.text, Date.parse(m.at)) : undefined}
                // The line just sent from this phone and just pushed back by the computer: first write "✓ Window received" for three seconds (when pushed back the local bubble is replaced by this item, so the green tick has to appear here; simulator screen recording)
                justSent={!!m && m.via !== 'pc' && mine.some((x) => !!x.msgId && echoes(m, x) && Date.now() - x.at < 60_000)}
                live={it.kind === 'message' && liveDrawn.has(it.m)}
                reply={replies.get(i)}
                onRun={doRun}
                pics={it.kind === 'message' ? picOf.get(it.m) : undefined}
              />
            </View>
            </React.Fragment>
          );
        })}

        {/* Answer streamed as it is written: the computer reports the text it is writing, placed last in the conversation and looking like the words it has finished saying; once written that sentence enters the conversation and this is withdrawn, position unchanged */}
        {liveWords ? (
          <View style={styles.row} accessibilityLiveRegion="none">
            <Markdown text={liveWords} size={txt.body.fontSize} onRun={doRun} writing />
          </View>
        ) : null}

        {/* When parked waiting for your decision it is doing nothing: do not write "thinking about the next step", and the step in the checklist does not spin either (a window parked for a long time showed "thinking about the next step 11 hours 54 minutes") */}
        {/* The red line when it has not opened after a minute stays as before; the grey "The computer is opening this task" no longer appears on its own and is drawn as if running.
                        The "Running" block is no longer in the conversation, it is fixed above the composer */}
        {opening && openingSlow && !firstMine ? <Opening slow /> : null}
        {/* Window closed or collapsed: the conversation does not write "window not open" (you can still send below, and sending makes the computer call it back in the background; this block just took up room) */}
        {opening || early ? null : row.kind === 'stopped' ? <Rest title={tr('detail.stoppedTitle')} hint={row.hint} /> : null}
        <ConnBanner s={{ link: s.link, connecting: !!pcv?.connecting, hush: s.hush, pcOnline, lastSeenPc, offlineLabel: s.offlineLabel, loaded: true }} body={tr('detail.offlineBanner')} />

        {/* Only this turn's checklist at the bottom; the one from the previous turn is folded into one row left in the conversation */}
        {(task.checklist?.items?.length && !staleChecklist(task)) || where ? (
          <ChecklistCard list={staleChecklist(task) ? null : task.checklist} live={busy && !offline && !looksStale(task)} still={!!barCard || inWin} offlineAt={offline ? hhmm(lastSeenPc) : undefined} where={where} onDiff={files.length ? openDiff : undefined} />
        ) : null}

        {/* The card waiting for your decision is the last card in the conversation and scrolls with it (before it floated at the bottom and blocked the whole conversation). The first row says which kind, not how long it has waited.
                        The full plan and big changes are in this card, above the buttons: what to decide and the basis for deciding are not split in two places */}
        {barCard ? (
          <DecisionCard
            // The frame and the first row "which kind" are drawn by the card itself: when the card collapses the frame goes too, so no single row of text is left
            frame={[rowCard(t), styles.decide]}
            label={flat(barCard.typeLabel)}
            // One state per card: after the previous one was tapped "Allow" and collapsed, the new card that follows right behind must not inherit its "collapsed",
            // otherwise only the line "window asks you" would remain, with the question and buttons all gone
            key={barCard.id}
            v={barCard}
            // Several questions at once: measure where the card is, and on open park at the start of the card
            onLayout={(e) => {
              const { y, height } = e.nativeEvent.layout;
              partsBox.current = barCard.kind === 'question' && (barCard.parts?.length ?? 0) > 1 ? { id: barCard.id, y, h: height } : null;
              if (holdingCard()) cardStick.current?.now(); // Just parked, and the card was pushed down by the content attached in front: follow to the new start
              else landOnPartsRef.current();
            }}
            computerOnline={pcOnline}
            deliveredHere={!card && !!(leaving ?? justLeft)}
            onGone={() => {
              setGoneId(barCard.id);
              setLeaving(null);
            }}
            onOpen={() => navigation?.navigate?.('Release', { cardId: barCard.id })}
            onDiff={files.length ? openDiff : undefined}
            onOwn={() => inputRef.current?.focus()}
            onWriting={onCardWriting}
          >
            {planText ? <Markdown text={planText} size={txt.sub.fontSize} /> : bigDiff ? <DiffBlock lines={bigDiff} /> : null}
          </DecisionCard>
        ) : inWin && !card ? (
          // Parked in that window on the computer and the phone cannot answer: write what is asked and why it cannot be answered, with "Open on the computer"
          <InWindowCard inTask task={task} now={now} />
        ) : null}

        {/* Lines you just sent and not yet handed into the window are placed below all the cards, right against the composer, so the status row below is seen at a glance; once handed in they go back to their time in the conversation
                        (with the checklist card at the very bottom, a line just sent would be separated above it). Swapped only once the computer's copy has arrived and been drawn */}
        {/* A new task's first sentence and images, while the computer has not given an id, are just what was sent: a time row above, and below it where it has got to */}
        {firstMark ? <Text style={[styles.small, { color: t.textSub, textAlign: 'center', fontWeight: '500' }]}>{firstMark}</Text> : null}
        {firstHere && o ? <FirstSay o={o} what={what} onResend={() => resendOpening(o.key)} onBack={() => backToEdit(false)} /> : null}
        {/* Ones with nothing new in the conversation after sending are placed here; if Claude went on to speak, that line stays above at the position it was sent */}
        {aside(woven.tail, placed.tail, false)}
        {placed.tail.map(bubble)}
        {aside(woven.tail, placed.tail, true)}
        {/* Lines written again while there is no id: they appear on the spot, saying they will be handed over once the computer has opened it; if it is known it cannot open, they say not delivered (these lines are also carried back to the composer page when going back to edit) */}
        {preId && o ? o.queued.map((q, i) => <QueuedSay key={`${q.at}-${i}`} text={q.text} waiting={canQueue} last={i === o.queued.length - 1} />) : null}
        {/* A new task not opened after a minute writes a red line */}
        {opening && openingSlow && firstMine ? <Opening slow /> : null}
        {fresh && o?.failed ? <OpenRefused o={o} onBack={() => backToEdit(false)} /> : null}
      </ScrollView>

      <TopBar
        top={insets.top}
        title={title}
        sub={sub}
        // The default level (official auto) is not attached, only other choices are (a red line on every task would be too noisy)
        // When the computer recognizes the official five modes (the task carries mode) write the official name, same as the computer's bottom bar; Auto is the default and is not attached
        mark={task.mode ? (modeOf(task) === 'auto' ? undefined : { text: tr(`mode.${modeOf(task)}`), color: t.textSub }) : task.tier === 'official' ? undefined : { text: tr(`task.tier.${task.tier}`), color: task.tier === 'auto' ? t.greenText : t.textSub }}
        onBack={onBack}
        onTitle={openInfo}
        act={{ name: 'ellipsis', else: 'more', say: tr('detail.more'), onPress: openInfo }}
        under={s.fromName ? <FromBar name={s.fromName} onPress={() => s.fromId && openTask(s.fromId)} /> : undefined}
      />

      {newBelow ? (
        <Drop
          height={40}
          label={tr('proc.newBelow')}
          icon={<Sym name="arrow.down" else="arrowDown" size={13} color={t.text} />}
          onPress={() => {
            pinned.current = true;
            stickToEnd(true);
            setNewBelow(false);
          }}
          style={{ ...styles.newBelow, bottom: bottomH + 4 }}
        />
      ) : null}

      <View pointerEvents="box-none" onLayout={(e) => setBottomH(e.nativeEvent.layout.height)} style={[styles.bottom, { paddingBottom: kb ? 8 : Math.max(12, insets.bottom - 8) }]}>
        {/* Only the blank strip at the very top is a gradient; below it ("Running" and the composer) sits on a solid background, so the conversation text does not show through from behind when scrolling up */}
        <View pointerEvents="none" style={[styles.fadeTop, { experimental_backgroundImage: `linear-gradient(0deg, ${t.grouped} 0%, ${t.grouped}00 100%)` }]} />
        <View pointerEvents="none" style={[styles.solidBelow, { backgroundColor: t.grouped }]} />
        {/* "Running" is fixed above the composer: it does not scroll with the conversation, and rises with the composer when the keyboard comes up; appears once and disappears once per turn */}
        {nowOn && stoppedSay === null ? <Now detail={detail} task={task} taskId={id} list={staleChecklist(task) ? null : task.checklist} early={early} held={held.held} /> : null}
        {/* Typing @ at the start of a line: pops up the people in this window; picking someone writes whom it is sent to and which matter it is attached to */}
        {stoppedSay === null && !dockAway ? (
          <>
            <AtList p={at} here={ppl.here} />
            <AtHint p={at} />
            <HeldLine p={at} onClaude={giveClaude} />
          </>
        ) : null}
        <View style={[rowCard(t), styles.dock, dockAway ? { display: 'none' } : null]}>
        {stoppedSay !== null ? (
          // The window stopped on the computer cannot receive what the phone sends
          <View style={styles.ask}>
            <Text style={{ color: t.text, ...txt.title }}>{tr('detail.stoppedCardTitle')}</Text>
            <Text style={{ color: t.textSub, ...txt.sub }}>{tr('detail.stoppedCardBody')}</Text>
            <BigButton n={1} label={forkId && forkSt?.kind !== 'done' ? tr('newtask.opening') : tr('detail.fork')} disabled={!!forkId && forkSt?.kind !== 'done' && forkSt?.kind !== 'expired'} feel="big" onPress={() => setForkId(sync.fork(id, stoppedSay))} />
            <Text style={[styles.small, { color: t.textSub, marginTop: -4 }]}>{tr('detail.forkNote')}</Text>
            {forkSt?.kind === 'done' && forkSt.result.outcome !== 'started' ? <Text style={{ color: t.redText, fontSize: txt.meta.fontSize }}>{forkSt.result.message ?? tr('detail.forkFailed')}</Text> : null}
            <BigButton n={3} label={tr('detail.backToPc')} onPress={() => setStoppedSay(null)} />
          </View>
        ) : (
          writer
        )}
        </View>
      </View>
      </View>

      <MenuSheet
        visible={sheet}
        title={title}
        sub={[projectLine(shortProject(task.project), inCopy, title, tr)?.replace(/ · /g, '  ') ?? '', task.pc_label ?? '', fresh ? '' : (startedAt(detail?.started_at ?? task.started_at, now, tr) ?? '')].filter(Boolean).join('  ')}
        task={task}
        // A new task not yet in the ledger: none of those items in the menu can be used now, so only one line is written, not a list
        opening={fresh}
        people={
          <PeopleGroup
            here={ppl.here}
            note={flow.note}
            onAdd={flow.onAdd}
            onRemove={flow.onRemove}
            onOpen={(h) => go(() => openContact(navigation, h.contact.account_id))}
          />
        }
        online={pcOnline}
        changes={changedFiles(task, files.length) ? tr('pane.mergeFilesN', { n: changedFiles(task, files.length) }) : undefined}
        onChanges={() => go(openDiff)}
        used={used ? [fmtTok(task.usage?.tokens ?? 0), used.usd].filter(Boolean).join('  ') : undefined}
        onUsed={() =>
          go(() => {
            const q = splitQid(task.id);
            navigation?.navigate?.('UsageTask', { pc: q.pc, taskId: q.id, name: title, from: tr('common.back') });
          })
        }
        stopped={stopped}
        splitFrom={s.fromName}
        onSplitFrom={() => s.fromId && go(() => openTask(s.fromId!))}
        splits={s.children}
        onSplits={() => go(() => navigation?.navigate?.('SplitTasks', { id, name: title }))}
        onClose={() => setSheet(false)}
        onCompact={() => (setSheet(false), doSay('/compact'))}
        onSlash={() => (setSheet(false), setDraft('/'))}
        onHide={() => {
          setSheet(false);
          setHidden(task.id, !task.hidden);
          showToast(tr(task.hidden ? 'tasks.unhidden' : 'tasks.hiddenToast'));
        }}
      />
      {flow.sheet}
      {ppl.sheets}
      <IntroSheet visible={voiceSheet === 'intro'} provider={voiceCfg?.provider ?? ''} onOk={() => void onIntroOk()} onLater={() => setVoiceSheet(null)} />
      <PermSheet visible={voiceSheet === 'perm'} onClose={() => setVoiceSheet(null)} />
      <Toast text={toast} />
      {/* Images and files sent are also recorded in the sync layer: the conversation shows the local thumbnail (no file name), and "computer has it" is written only after the computer has saved them */}
      {/* Picking does not block the screen: images stay on the composer and upload in the background right away (before, a layer blocked and they uploaded one by one) */}
      <AttachSheet
        visible={!!attach}
        taskId={id}
        from={attach}
        onClose={() => setAttach(null)}
        onPicked={(list) => {
          for (const f of list) startUpload(f, fileIo, compressVideo);
          setPicked((x) => [...x, ...list.filter((f) => !x.some((y) => y.uri === f.uri))]);
        }}
      />
    </View>
  );
}

/** One entry in "conversation and process": what you said, what Claude said, what was done between two lines, how a turn ended, what is in progress. No redraw if the content is unchanged. */
const TimelineRow = memo(
  function TimelineRow({ it, taskId, clip, justSent, live, reply, onRun, pics }: { it: Item; taskId: string; clip?: Clip; justSent: boolean; live: boolean; /** this turn is finished and this is its last line: the text copied out for the whole turn */ reply?: string; onRun?: (command: string) => void; /** the copy of the image you sent stored on the phone */ pics?: { name: string; uri: string }[] }) {
    const t = useTheme();
    const { t: tr } = useTranslation();
    if (it.kind === 'fold') return <Fold steps={it.steps} />;
    if (it.kind === 'live') return null; // The step in progress is written at the bottom (Now)
    if (it.kind === 'list') return <DoneList list={it.list} />;
    if (it.kind === 'end') return <Text style={[styles.small, { color: t.textSub }]}>{flat(endLine(it.m, tr))}</Text>;
    const m = it.m;
    // An image drawn by Claude for people to look at: drawn in place at the position where it was drawn
    if (m.who === 'note' && m.kind === 'drawing') return <Drawing m={m} live={live} />;
    if (m.who === 'note' && m.kind === 'settled')
      return <Text style={[styles.small, { color: t.textSub, textAlign: 'center' }]}>{settledLine(m, tr)}</Text>;
    if (m.who === 'note') {
      // The model-switch line (MS3 grey, MS4 red), small centred text
      const n = modelNote({ ...m, outcome: m.outcome ?? 'applied' }, tr);
      return <Text style={{ color: n.failed ? t.redText : t.textSub, fontSize: txt.tiny.fontSize, textAlign: 'center', paddingHorizontal: 12 }}>{flat(n.text)}</Text>;
    }
    // Claude's words are not in a bubble, the text spans the whole row, laid out properly (this page does the most operations)
    // After a turn finishes, two small icons "Copy" and "Share" under the last paragraph; what is copied is everything Claude said this turn (as in the Claude app)
    // A code block in a reply marked as a command with only one line, and "! command", carry "Run", and historical messages carry it too
    if (m.who !== 'you')
      return reply ? (
        <View>
          <Markdown text={m.text} size={txt.body.fontSize} onRun={onRun} />
          <ReplyActions text={reply} />
        </View>
      ) : (
        <Markdown text={m.text} size={txt.body.fontSize} onRun={onRun} />
      );
    // A file sent from the phone: the English line the computer hands Claude is only for Claude, and here it is drawn as a thumbnail or file name
    const file = fileOfMessage(m as typeof m & { file?: { name: string; mime?: string } });
    const split = file ? { words: '', files: [file.name], missing: [] as string[] } : splitSentFiles(m.text);
    const words = split.words;
    const images = m.images ?? [];
    return (
      <View style={{ alignItems: 'flex-end', gap: 5 }}>
        {words || clip ? (
          // What you said can also be selected by long press in place
          <View style={[styles.bubble, styles.bubbleMe, { backgroundColor: t.bubbleMe }]}>
            {words ? <SelText style={[styles.bubbleText, { color: t.text }]}>{ownText({ ...m, text: words }, tr)}</SelText> : null}
            {clip ? <PlayRow clip={clip} style={{ ...styles.playSep, borderTopColor: t.separator }} /> : null}
          </View>
        ) : null}
        <SentFiles taskId={taskId} names={split.files} missing={split.missing} mime={file?.mime} images={images} pics={pics} />
        <Received id={`${taskId}|${m.at}|${m.text}`} justSent={justSent} text={file ? 'detail.fileSaved' : 'pane.delivered'} />
        {/* The line typed on the computer that is still queued: the same row of faded text, without "Send now" (that line was not sent from this phone and has no id for it); the orange "queued" text was withdrawn */}
        {it.receipt?.kind === 'queued' ? <Text style={[styles.small, { color: t.textSub, textAlign: 'right', maxWidth: '82%' }]}>{tr('proc.receiptQueued')}</Text> : null}
      </View>
    );
  },
  (a, b) => a.taskId === b.taskId && a.clip === b.clip && a.justSent === b.justSent && a.live === b.live && a.reply === b.reply && picKey(a.pics) === picKey(b.pics) && sameItem(a.it, b.it),
);

/** The line shown for a task from before installation when it cannot be read live from Claude's records; if it was read, or it is not that kind of task, returns null */
const PAST_LINES: Record<string, string> = { reading: 'detail.pastReading', none: 'detail.pastNone', failed: 'detail.pastFailed', unsupported: 'detail.pastUnsupported' };
const pastLine = (past?: string): string | null => (past ? (PAST_LINES[past] ?? null) : null);

const picKey = (l?: { name: string; uri: string }[]) => (l ? l.map((x) => x.uri).join('\n') : '');

const isImage = (mime?: string, name?: string) => (mime ? mime.startsWith('image/') : /\.(png|jpe?g|gif|heic|heif|webp|bmp|tiff?)$/i.test(name ?? ''));

/**
  * Images and files you sent: ones sent from this phone (within 30 days) use the copy stored on the phone, clear both in the conversation and when opened, and are not requested from the computer;
  * others use the preview of the computer's copy (images; if the computer did not keep it, it says "this image was not kept on the computer"); non-images write the file name. Images pasted on the computer (with no matching file name) are still laid out one by one.
 */
function SentFiles({ taskId, names, missing, mime, images, pics }: { taskId: string; names: string[]; missing: string[]; mime?: string; images: DetailImage[]; pics?: { name: string; uri: string }[] }) {
  const { t: tr } = useTranslation();
  if (!names.length && !missing.length && !images.length) return null;
  const used = new Set<string>();
  const usedPic = new Set<number>();
  const out: React.ReactNode[] = [];
  // Images a new task carries are only in images and not written into the text: they are also matched to the local copy by name
  const all = names.length ? names : (pics ?? []).map((p) => p.name);
  for (const name of all) {
    const k = (pics ?? []).findIndex((p, j) => !usedPic.has(j) && p.name === name);
    if (k >= 0) usedPic.add(k);
    const local = k >= 0 ? pics![k] : undefined;
    const im = images.find((x) => !used.has(x.id) && !!x.name && (x.name === name || x.name.endsWith(name) || name.endsWith(x.name)));
    if (im) used.add(im.id);
    if (local) out.push(<Picture key={`l-${name}-${k}`} uri={local.uri} label={tr('detail.picture')} />);
    else if (im) out.push(<Pictures key={`p-${name}`} taskQid={taskId} images={[im]} align="flex-end" />);
    else if (isImage(mime, name)) out.push(<NoPicture key={`n-${name}`} text={tr('detail.pictureMissing')} />);
    else out.push(<FileChip key={`f-${name}`} name={name} />);
  }
  // Not all arrived in 60 seconds and the computer opened the window without waiting: that one says "not uploaded"
  for (const name of missing) out.push(<NoPicture key={`m-${name}`} text={`${name}  ${tr('newtask.fileMissing')}`} />);
  const rest = images.filter((x) => !used.has(x.id));
  if (rest.length) out.push(<Pictures key="rest" taskQid={taskId} images={rest} align="flex-end" />);
  return <View style={styles.sentFiles}>{out}</View>;
}

/** A file that is not an image: a light block with a file icon and name */
function FileChip({ name }: { name: string }) {
  const t = useTheme();
  return (
    <View accessible accessibilityLabel={name} style={[styles.fileChip, { backgroundColor: t.bubbleMe }]}>
      <Sym name="doc" else="file" size={15} weight="regular" color={t.textBody} />
      <Text numberOfLines={1} ellipsizeMode="middle" style={{ color: t.text, ...txt.sub, flexShrink: 1 }}>{name}</Text>
    </View>
  );
}

/** A time that ticks every second: only the small block using it redraws, not the whole page. */
function useNowEachSecond(): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

/** The line just sent and just taken by the window first gets a green tick "Window received" for three seconds (same as MyBubble), then nothing is written: the one on the right is what you said, and what time you said it is in the time row above. */
// The lines that have already shown the green tick: when the list is rearranged or the page reopened they do not show it a second time
const captionShown = new Set<string>();
function Received({ id, justSent, text }: { id: string; justSent: boolean; text: string }) {
  const { t: tr } = useTranslation();
  const [fresh, setFresh] = useState(() => justSent && !captionShown.has(id));
  useEffect(() => {
    if (!fresh) return;
    captionShown.add(id);
    const timer = setTimeout(() => setFresh(false), 3000);
    return () => clearTimeout(timer);
  }, [fresh, id]);
  return fresh ? <Got text={tr(text)} buzz /> : null;
}
function Got({ text, buzz = false }: { text: string; /** is the "window received" kind (the computer has saved it and handed it over): buzzes when it appears */ buzz?: boolean }) {
  const t = useTheme();
  // The light "tap" when "Window received" appears; the local bubble and the item pushed back each appear once, and within a few seconds only one buzz (buzz.ts)
  const looking = useIsFocused();
  useEffect(() => {
    if (buzz && looking && AppState.currentState === 'active' && gotBuzz(Date.now())) haptic('pick');
    // Only at the moment it appears
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }} accessible accessibilityLiveRegion="polite">
      <Sym name="checkmark" else="checkTiny" size={11} weight="bold" color={t.greenText} />
      <Text style={[styles.small, { color: t.greenText, fontWeight: '600' }]}>{text}</Text>
    </View>
  );
}

/**
  * The line you sent: while the computer has not received it, "Sending..." with a spinner; with no ack after 5 seconds "Still sending..." (not red);
  * only when the line is broken or there is no ack after 30 seconds is it red "Not delivered to the computer"; when the computer received it and is waiting for the window to finish this turn there is no spinner and it writes "Computer received it · it will be handed over when this turn finishes";
  * once handed in, the green tick "Window received" stays 3 seconds. Files: only when the computer has saved them and also told the window (saved) does it write "Computer has it".
 */
/** Printed by a command that ran without the result being handed back: show a few lines first, tap once to expand all (no scrolling inside the small box) */
function RunOutput({ text }: { text: string }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const [all, setAll] = useState(false);
  if (text === '') return <Text style={{ color: t.textSub, fontSize: txt.tiny.fontSize }}>{tr('detail.runNoOutput')}</Text>;
  const long = text.split('\n').length > 6;
  return (
    <Pressable accessibilityRole={long ? 'button' : undefined} disabled={!long} onPress={() => setAll((x) => !x)} style={{ alignSelf: 'stretch', backgroundColor: t.secondary, borderRadius: 12, borderCurve: 'continuous', padding: 10, gap: 4 }}>
      <Text style={{ color: t.textSub, fontSize: txt.tiny.fontSize }}>{tr('detail.runOutput')}</Text>
      <Text numberOfLines={all ? undefined : 6} style={{ color: t.text, fontFamily: MONO, ...txt.mono }}>
        {text}
      </Text>
      {long ? <Text style={{ color: t.textSub, fontSize: txt.tiny.fontSize, fontWeight: '600' }}>{tr(all ? 'pane.mergeLess' : 'pane.mergeMore')}</Text> : null}
    </Pressable>
  );
}

function MyBubble({ say, taskId, away = false, quiet = false, sendNow = false, onStopped, onSayAgain, onFileAgain }: { say: Outgoing; taskId: string; away?: boolean; quiet?: boolean; sendNow?: boolean; onStopped: () => void; onSayAgain: (text: string, resume: boolean) => void; onFileAgain: (say: Outgoing) => void }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  // "Stop first and say" was tapped: no longer shown (stopping follows the usual stop feedback, and the line still goes in as soon as this step finishes)
  const [stopAsked, setStopAsked] = useState(false);
  const st = useSendStatus(say.msgId);
  const phase = useSendPhase(say.msgId, say.at, taskId);
  const outcome = st?.kind === 'done' ? st.result.outcome : undefined;
  // The line tapped "Run" was stopped on the computer: no "open another copy" white card; opening another copy would hand "! command" to Claude as a sentence
  const stoppedOnPc = outcome === 'window_stopped' && !say.run;
  // The desktop app's window took the fallback path: this command was said for you to Claude so that it runs it, not run as is
  const asked = !!say.run && st?.kind === 'done' && st.result.message === 'asked';
  // The white card only pops up once at the moment of rejection; after tapping "Continue on the computer" and it collapses it does not pop up again
  const fired = React.useRef(false);
  useEffect(() => {
    if (stoppedOnPc && !fired.current) {
      fired.current = true;
      onStopped();
    }
  }, [stoppedOnPc, onStopped]);
  // Images still uploading: drawn as "just sent" (a thin ring on the image), not counted as not sent; failing to upload is written separately
  const state = say.opened ? 'delivered' : say.uploading === true ? 'sending' : say.uploading === 'failed' ? 'upfailed' : say.msgId === null ? 'rejected' : sayState(st, phase, !!say.file);
  const delivered = state === 'delivered';
  const [deliveredAt, setDeliveredAt] = useState(0);
  useEffect(() => {
    if (delivered && !deliveredAt) setDeliveredAt(Date.now());
  }, [delivered, deliveredAt]);
  // Images or files the computer received and is fetching: as with sending text, looks sent on the spot and nothing is written below
  // (it used to spin as soon as it was received and write "Computer received it, fetching the file..."); only after fetching for FETCH_SLOW_MS without finishing does it write "Still sending..."
  const [fetchingAt, setFetchingAt] = useState(0);
  useEffect(() => {
    if (state !== 'fetching') return void (fetchingAt && setFetchingAt(0));
    if (!fetchingAt) setFetchingAt(Date.now());
    const timer = setTimeout(() => setTick((x) => x + 1), FETCH_SLOW_MS + 100);
    return () => clearTimeout(timer);
  }, [state, fetchingAt]);
  // The green tick stays 3 seconds then changes back to writing nothing
  const [, setTick] = useState(0);
  useEffect(() => {
    if (!deliveredAt) return;
    const timer = setTimeout(() => setTick((x) => x + 1), 3000);
    return () => clearTimeout(timer);
  }, [deliveredAt]);
  // A light shake at the moment of not delivered / rejected
  const [shakeAt, setShakeAt] = useState(0);
  const bad = state === 'rejected' || state === 'failed' || state === 'expired' || state === 'upfailed';
  useEffect(() => {
    // Line or images not sent: a light shake, then another "failed" haptic (the tap itself already gave the "decided" one)
    if (bad) (setShakeAt(Date.now()), haptic('fail'));
  }, [bad]);
  let line: React.ReactNode;
  let faded = false;
  const red = (text: string) => <Text style={{ color: t.redText, fontSize: txt.tiny.fontSize }}>{text}</Text>;
  const gray = (text: string, spin: boolean) => (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }} accessible accessibilityLiveRegion="polite">
      {spin ? <Busy color={t.textSub} scale={0.6} /> : null}
      <Text style={[styles.small, { color: t.textSub }]}>{text}</Text>
    </View>
  );
  // Really cannot go in: plain words say why, followed by a tappable one. For a closed window "call it back and send again", for others "send again"
  const again = (label: string, resume: boolean) => (
    <Pressable accessibilityRole="button" onPress={() => (say.file ? onFileAgain(say) : onSayAgain(say.text, resume))} hitSlop={{ top: 12, bottom: 12, left: 8, right: 8 }} style={[styles.miniPill, { backgroundColor: t.secondary }]}>
      <Text style={{ color: t.text, fontSize: txt.tiny.fontSize }}>{label}</Text>
    </Pressable>
  );
  if (state === 'upfailed') {
    line = (
      <View style={{ flexDirection: 'row', gap: 8, alignItems: 'center', flexWrap: 'wrap', justifyContent: 'flex-end' }}>
        {red(tr('detail.uploadFailed'))}
        {again(tr('detail.sayAgain'), false)}
      </View>
    );
  } else if (state === 'stopped') {
    // You tapped stop while the computer was waking the window: you stopped it yourself, so it is not like an error, grey text, no shake or buzz; followed by a "send again"
    line = (
      <View style={{ flexDirection: 'row', gap: 8, alignItems: 'center', flexWrap: 'wrap', justifyContent: 'flex-end' }}>
        {gray(tr('detail.saidStopped'), false)}
        {again(tr('detail.sayAgain'), false)}
      </View>
    );
  } else if (state === 'rejected' && say.run && outcome === 'ran_not_handed') {
    // The command ran but the result was not handed to Claude (the window was stopped on the computer): say clearly it has already run and show what it printed; no "send again", since tapping again would run it again
    const out = ((st as { result: { message?: string } }).result.message ?? '').trimEnd();
    line = (
      <View style={{ alignItems: 'flex-end', gap: 6, alignSelf: 'stretch' }}>
        {red(tr('task.run.ran_not_handed'))}
        <RunOutput text={out} />
      </View>
    );
  } else if (state === 'rejected' && say.run && outcome) {
    // "Run" tapped but did not run: plain words say why. For a session collapsed in the desktop app the computer wakes it first; if the terminal window is closed it does not start another in the background (that takes a line from you),
    // if you did not allow it or the permission settings do not let it run there is no "tap again"; for others there is
    const msg = (st as { result: { message?: string } }).result.message ?? '';
    const key = outcome === 'refused' ? (msg === 'person' ? 'refused_person' : msg === 'no_answer' ? 'refused_no_answer' : 'refused_rule') : outcome;
    const retry = key === 'refused_no_answer' || key === 'failed' || key === 'stopped';
    line = (
      <View style={{ flexDirection: 'row', gap: 8, alignItems: 'center', flexWrap: 'wrap', justifyContent: 'flex-end' }}>
        {red(tr(`task.run.${key}`, { defaultValue: tr('task.run.failed') }))}
        {retry ? again(tr('detail.sayAgain'), false) : null}
      </View>
    );
  } else if (state === 'rejected') {
    const why = outcome && !say.file && !stoppedOnPc ? tr(`task.say.${outcome}`, { defaultValue: (st as { result: { message?: string } }).result.message ?? '' }) : '';
    line = !outcome
      ? red(tr('detail.rejected'))
      : say.file
        ? red(tr(`attach.result.${outcome}`, { defaultValue: tr('attach.result.failed') }))
        : stoppedOnPc
          ? red(tr('detail.rejected'))
          : (
            <View style={{ flexDirection: 'row', gap: 8, alignItems: 'center', flexWrap: 'wrap', justifyContent: 'flex-end' }}>
              {red(why || tr('detail.rejected'))}
              {again(tr(outcome === 'window_closed' ? 'detail.bringBackSay' : 'detail.sayAgain'), outcome === 'window_closed')}
            </View>
          );
  } else if (delivered) line = say.opened ? null : Date.now() - (deliveredAt || Date.now()) < 3000 ? <Got buzz text={tr(say.file ? 'detail.fileSaved' : say.run ? (asked ? 'detail.runAsked' : 'detail.runDone') : 'pane.delivered')} /> : null;
  // The line below is already drawn as if running: the computer waking the window or handing into the window write nothing separate
  // Typing as the answer to a card: the moment the computer receives it, it goes into the window, there is no "wait for this step to finish" and certainly no "stop first and say" (tapping it stops the turn that is handling this line)
  else if (state === 'waiting' && (quiet || say.answer)) line = null;
  else if (state === 'waiting' && stopAsked)
    // "Send now" tapped: tick on the spot saying what was done (tapping only made those few words vanish, like no response)
    line = <Got text={tr('detail.stopAsked')} />;
  else if (state === 'waiting')
    // The computer received it and it is still busy: one faded line "It will look at this when it finishes what it is doing", and after the last line a tappable "Send now" (it is text, not a button).
    // Tapping only affects this line: it carries this line's id, and the computer only interrupts the current work if it is still queued in the window, and does nothing if it already went in
    line = (
      <View style={{ flexDirection: 'row', gap: 6, alignItems: 'center', flexWrap: 'wrap', justifyContent: 'flex-end' }}>
        {/* Window closed or collapsed: the words go with the window and are seen on return, there is no current work to stop */}
        {gray(tr(say.run ? 'detail.runTaken' : away ? 'detail.takenAway' : say.file ? 'detail.takenFile' : 'detail.takenBubble'), false)}
        {/* The line that tapped "Run" is not a message, one that only sends images and files, or one that is not the last line: no "Send now" */}
        {!sendNow || say.file || away || say.run || !say.msgId ? null : (
          <>
            <Text style={[styles.small, { color: t.textSub }]}>·</Text>
            <Pressable
              accessibilityRole="button"
              onPress={() => {
                haptic('done');
                setStopAsked(true);
                sync.stop(taskId, say.msgId);
              }}
              hitSlop={{ top: 12, bottom: 12, left: 8, right: 8 }}
            >
              <Text style={[styles.small, { color: t.accentText, fontWeight: '600' }]}>{tr('detail.stopFirst')}</Text>
            </Pressable>
          </>
        )}
      </View>
    );
  else if (state === 'fetching') line = fetchingAt && Date.now() - fetchingAt >= FETCH_SLOW_MS ? gray(tr('common.stillSending'), true) : null;
  else if (state === 'expired') line = red(tr('pane.expired'));
  else if (state === 'failed') {
    line = (
      <View style={{ flexDirection: 'row', gap: 8, alignItems: 'center' }}>
        {red(tr('detail.notDelivered'))}
        <Pressable accessibilityRole="button" onPress={() => say.msgId && sync.resendNow(say.msgId)} hitSlop={{ top: 12, bottom: 12, left: 8, right: 8 }} style={[styles.miniPill, { backgroundColor: t.secondary }]}>
          <Text style={{ color: t.text, fontSize: txt.tiny.fontSize }}>{tr('detail.resend')}</Text>
        </Pressable>
      </View>
    );
  } else if (state === 'queued') {
    line = <Text style={{ color: t.textSub, fontSize: txt.tiny.fontSize }}>{tr('detail.queuedBubble')}</Text>;
    faded = true;
  } else if (state === 'slow') line = gray(tr('common.stillSending'), true);
  // Just sent: the bubble looks sent, with no "Sending..." below and no greying (a tap gives an immediate result); only when the computer has not replied after 5 seconds does it write "Still sending..."
  else line = null;
  const f = say.file;
  return (
    <View style={{ alignItems: 'flex-end', gap: 5, opacity: faded ? 0.6 : 1 }}>
      {f ? (
        <View>
          {f.kind === 'image' && f.uri ? <Picture uri={f.uri} label={tr('detail.picture')} /> : <FileChip name={f.name} />}
          {/* Uploading: a thin ring at the bottom right of the image, not covering the image */}
          {say.uploading === true ? (
            <View pointerEvents="none" style={styles.upRing}>
              <Busy color="#FFFFFF" scale={0.55} />
            </View>
          ) : null}
        </View>
      ) : (
        <View style={[styles.bubble, styles.bubbleMe, { backgroundColor: t.bubbleMe }]}>
          <SelText style={[styles.bubbleText, { color: t.text }]}>{say.text}</SelText>
        </View>
      )}
      <Shake at={shakeAt}>{line}</Shake>
    </View>
  );
}

function StopButton({ taskId, stopId, sentAt, onStop, showOk }: { taskId: string; stopId: string | null; sentAt: number; onStop: (id: string | null, at: number) => void; showOk: boolean }) {
  const { t: tr } = useTranslation();
  const st = useSendStatus(stopId);
  const phase = useSendPhase(stopId, sentAt, taskId);
  const pending = !!stopId && st?.kind !== 'done' && phase !== 'expired' && phase !== 'failed';
  // Window took it (stopped, or was not running): the green tick stays one second; not stopped / not delivered: a light shake
  const ok = st?.kind === 'done' && (st.result.outcome === 'stopped' || st.result.outcome === 'not_running');
  const bad = (st?.kind === 'done' && !ok) || phase === 'expired' || phase === 'failed';
  // How long the green tick shows is managed by the page (showOk), and the button does not time it itself: a time it recorded itself would be the last stop's (simulator screen recording, the red "Stop" flashed back)
  const [shakeAt, setShakeAt] = useState(0);
  useEffect(() => {
    // Not stopped, not delivered: another "failed" haptic
    if (bad) (setShakeAt(Date.now()), haptic('fail'));
  }, [bad]);
  return (
    <Shake at={shakeAt}>
      {/* After sending, a spinner in place; once stopped a green tick for one second; if not delivered, tapping again is the same one (the computer only stops once) */}
      <RoundAct
        act="stop"
        say={tr('task.stop')}
        feel="done"
        status={pending ? 'busy' : showOk ? 'done' : undefined}
        onPress={() => (phase === 'failed' && stopId && sync.resendNow(stopId) ? onStop(stopId, Date.now()) : onStop(sync.stop(taskId), Date.now()))}
      />
    </Shake>
  );
}

/** What was done between two lines: folded by default to one grey line "Ran 3 commands, changed 2 files ›", tap to open item by item (the phone screen is narrow, so always fold first). Commands are written as dark terminal blocks. */
/** Where one pending image above the composer has got to: a thin ring while uploading, a tick when done, red text "not uploaded" if the upload failed. */
function UploadMark({ uri }: { uri: string }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const [, setTick] = useState(0);
  useEffect(() => onTrack(uri, () => setTick((x) => x + 1)), [uri]);
  const tr0 = trackOf(uri);
  const ready = tr0?.result?.ok === true;
  const bad = tr0?.result && !tr0.result.ok;
  return (
    <View style={[styles.upDot, { backgroundColor: bad ? t.card : 'rgba(0,0,0,0.45)' }]}>
      {bad ? <Text style={{ color: t.redText, fontSize: txt.tiny.fontSize, fontWeight: '600' }}>{tr('newtask.fileMissing')}</Text> : ready ? <Sym name="checkmark" else="checkTiny" size={10} weight="bold" color="#FFFFFF" /> : <Busy color="#FFFFFF" scale={0.45} />}
    </View>
  );
}

/**
  * A new task's first sentence and images, while the computer has not given a task id (it used to be drawn by a different simplified page, OpeningTask): looks like what you said in the conversation,
  * with below it where it has got to - after 5 seconds with no ack "Still sending...", computer offline "Will be sent when the computer comes online", after 30 seconds or a broken line red text with "Send again" (the same one resent,
  * the computer only opens it once), if expired or never sent at all red text with "Go back to edit". "Window received" is not written here: it only appears once the window has really received it and the computer's copy of the conversation has arrived.
 */
function FirstSay({ o, what, onResend, onBack }: { o: NewOpening; what: OpeningLine | null; onResend: () => void; onBack: () => void }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const bad = what === 'failed' || what === 'expired' || what === 'refused' || what === 'lost';
  const [shakeAt, setShakeAt] = useState(0);
  useEffect(() => {
    if (bad) (setShakeAt(Date.now()), haptic('fail'));
  }, [bad]);
  const pill = (label: string, onPress: () => void) => (
    <Pressable accessibilityRole="button" onPress={onPress} hitSlop={{ top: 12, bottom: 12, left: 8, right: 8 }} style={[styles.miniPill, { backgroundColor: t.secondary }]}>
      <Text style={{ color: t.text, fontSize: txt.tiny.fontSize }}>{label}</Text>
    </Pressable>
  );
  const red = (text: string) => <Text style={{ color: t.redText, fontSize: txt.tiny.fontSize }}>{text}</Text>;
  const row = (kids: React.ReactNode) => <View style={{ flexDirection: 'row', gap: 8, alignItems: 'center', flexWrap: 'wrap', justifyContent: 'flex-end' }}>{kids}</View>;
  let line: React.ReactNode = null;
  if (what === 'failed') line = row([<React.Fragment key="r">{red(tr('detail.notDelivered'))}</React.Fragment>, <React.Fragment key="p">{pill(tr('detail.resend'), onResend)}</React.Fragment>]);
  else if (what === 'expired' || what === 'lost') line = row([<React.Fragment key="r">{red(tr(what === 'expired' ? 'newtask.expired' : 'detail.notDelivered'))}</React.Fragment>, <React.Fragment key="p">{pill(tr('newtask.backToEdit'), onBack)}</React.Fragment>]);
  else if (what === 'queued') line = <Text style={{ color: t.textSub, fontSize: txt.tiny.fontSize }}>{tr('detail.queuedBubble')}</Text>;
  else if (what === 'slow')
    line = (
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }} accessible accessibilityLiveRegion="polite">
        <Busy color={t.textSub} scale={0.6} />
        <Text style={[styles.small, { color: t.textSub }]}>{tr('common.stillSending')}</Text>
      </View>
    );
  return (
    <View style={{ alignItems: 'flex-end', gap: 5, opacity: what === 'queued' ? 0.6 : 1 }}>
      <View style={[styles.bubble, styles.bubbleMe, { backgroundColor: t.bubbleMe }]}>
        <SelText style={[styles.bubbleText, { color: t.text }]}>{o.text}</SelText>
      </View>
      {o.files.map((f) => (f.kind === 'image' ? <Picture key={f.uri} uri={f.uri} label={tr('detail.picture')} /> : <FileChip key={f.uri} name={f.name} />))}
      <Shake at={shakeAt}>{line}</Shake>
    </View>
  );
}

/** A line written again while the computer has not finished opening: appears on the spot; under the last line it writes what it is waiting for. If it is known it cannot open, it says not delivered (carried back to the composer page when going back to edit). */
function QueuedSay({ text, waiting, last }: { text: string; waiting: boolean; last: boolean }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  return (
    <View style={{ alignItems: 'flex-end', gap: 5 }}>
      <View style={[styles.bubble, styles.bubbleMe, { backgroundColor: t.bubbleMe }]}>
        <SelText style={[styles.bubbleText, { color: t.text }]}>{text}</SelText>
      </View>
      {last ? <Text style={{ color: waiting ? t.textSub : t.redText, fontSize: txt.tiny.fontSize }}>{tr(waiting ? 'detail.openingQueued' : 'detail.notDelivered')}</Text> : null}
    </View>
  );
}

/** The computer says this task cannot be opened (it used to be in OpeningTask): red reason, "Go back to edit" returns to the composer page, with text and images intact. */
function OpenRefused({ o, onBack }: { o: NewOpening; onBack: () => void }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const refused = o.failed;
  const [shakeAt, setShakeAt] = useState(0);
  useEffect(() => setShakeAt(Date.now()), []);
  if (!refused) return null;
  const why = refused.outcome === 'not_trusted' ? tr('newtask.notTrustedBody') : refused.message && FOLDER_REASONS[refused.message] ? tr(FOLDER_REASONS[refused.message]) : (refused.message ?? refused.outcome);
  return (
    <Shake at={shakeAt}>
      <View style={[rowCard(t), { padding: 16, gap: 8 }]} accessible accessibilityLiveRegion="polite">
        <Text style={{ color: t.redText, fontSize: txt.body.fontSize, fontWeight: '600' }}>{tr(refused.outcome === 'not_trusted' ? 'newtask.notTrustedTitle' : 'newtask.failedTitle')}</Text>
        <Text style={{ color: t.textSub, ...txt.sub }}>{why}</Text>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, marginTop: 4 }}>
          <BigButton n={1} label={tr('newtask.backToEdit')} onPress={onBack} />
        </View>
        <Text style={[styles.small, { color: t.textSub }]}>{tr('newtask.keptAll')}</Text>
      </View>
    </Shake>
  );
}

/** The new task's window has not come up yet: a small spinner "The computer is opening this task"; if it has not come up after a minute, red text says it is slow and which step it is stuck at. */
function Opening({ slow }: { slow: boolean }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 4 }} accessible accessibilityLiveRegion="polite">
      {slow ? null : <Busy color={t.textSub} scale={0.7} />}
      <Text style={{ color: slow ? t.redText : t.textSub, ...txt.sub, flexShrink: 1 }}>{tr(slow ? 'detail.openingSlow' : 'detail.opening')}</Text>
    </View>
  );
}

/** The checklist of the previous turn: left at its finished position folded into one row "Checklist · all N steps done", tap to see everything, looking the same as the "Ran N commands" row. */
function DoneList({ list }: { list: Checklist }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const [open, setOpen] = useState(false);
  const label = tr('detail.listDone', { n: list.items.length });
  return (
    <View style={{ gap: 6 }}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={label}
        accessibilityState={{ expanded: open }}
        onPress={() => (animateNextLayout(), setOpen((x) => !x))}
        hitSlop={{ top: 8, bottom: 8 }}
        style={({ pressed }) => [styles.foldRow, { opacity: pressed ? 0.6 : 1 }]}
      >
        <Text style={{ color: t.textSub, ...txt.meta, flexShrink: 1 }}>{label}</Text>
        <Sym name={open ? 'chevron.up' : 'chevron.down'} else={open ? 'chevronUp' : 'chevronDown'} size={10} color={t.textSub} />
      </Pressable>
      {open ? <ChecklistCard list={list} live={false} still /> : null}
    </View>
  );
}

export function Fold({ steps }: { steps: Step[] }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const [open, setOpen] = useState(false);
  const failed = steps.filter((x) => x.error).length;
  // Each command is a dark terminal block; adjacent other steps (reading files, editing files...) go in one card
  const groups: Step[][] = [];
  for (const x of steps) {
    const last = groups[groups.length - 1];
    if (x.kind !== 'run' && last && last[0].kind !== 'run') last.push(x);
    else groups.push([x]);
  }
  return (
    <View style={{ gap: 6 }}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={foldSummary(steps, tr)}
        accessibilityHint={tr(open ? 'proc.hideSteps' : 'proc.showSteps')}
        accessibilityState={{ expanded: open }}
        onPress={() => (animateNextLayout(), setOpen((x) => !x))}
        hitSlop={{ top: 8, bottom: 8 }}
        style={({ pressed }) => [styles.foldRow, { opacity: pressed ? 0.6 : 1 }]}
      >
        <Text style={{ color: t.textSub, ...txt.meta, flexShrink: 1 }}>
          {foldSummary(steps, tr)}
          {failed ? <Text style={{ color: t.redText }}>{`  ${tr('proc.foldFailed', { count: failed })}`}</Text> : null}
        </Text>
        <Sym name={open ? 'chevron.up' : 'chevron.down'} else={open ? 'chevronUp' : 'chevronDown'} size={10} color={t.textSub} />
      </Pressable>
      {open
        ? groups.map((g) =>
            g[0].kind === 'run' ? (
              <TermBlock key={`${g[0].at}-run-${g[0].command}`} command={g[0].command ?? ''} note={g[0].error ? tr('proc.stepFailed') : hhmm(Date.parse(g[0].at))} noteBad={!!g[0].error} />
            ) : (
              <View key={`${g[0].at}-${g[0].kind}`} style={[rowCard(t), { paddingVertical: 4 }]}>
                {g.map((x, i) => (
                  <ListRow key={`${x.at}-${x.kind}-${x.file ?? x.what ?? ''}`} minHeight={44} style={{ paddingVertical: 8, gap: 10, alignItems: 'flex-start' }} last={i === g.length - 1}>
                    <View style={{ flex: 1, gap: 2 }}>
                      <Text style={{ color: t.textSub, fontSize: txt.tiny.fontSize }}>{tr(STEP_LABEL[x.kind])}</Text>
                      {x.file || x.what ? <Text style={x.file ? [styles.mono, { color: t.textBody }] : { color: t.textBody, fontSize: txt.sub.fontSize }}>{x.file ?? x.what}</Text> : null}
                    </View>
                    <Text style={{ color: x.error ? t.redText : t.textSub, fontSize: txt.tiny.fontSize }}>{x.error ? tr('proc.stepFailed') : hhmm(Date.parse(x.at))}</Text>
                  </ListRow>
                ))}
              </View>
            ),
          )
        : null}
    </View>
  );
}

const STEP_LABEL: Record<string, string> = { read: 'proc.stepRead', edit: 'proc.stepEdit', search: 'proc.stepSearch', agent: 'proc.stepAgent', web: 'proc.stepWeb', run: 'proc.liveRunning' };

/**
  * What it is doing now:
  * No longer in the conversation: fixed above the composer, does not scroll with it, and is always two lines high when shown (it used to sit between the conversation and the checklist card, and when a command ran an extra command box pushed the page taller,
  * and after finishing left 1.5 seconds of space before the whole page faded and folded, so a command every few seconds made it expand and drop; that command box and the space are both gone).
  * The first line stays as before: a spinner and a green line (heartbeat: "Running · running a command · {N} seconds", "{N} helpers at work", "Running · background"...);
  * the second line is one truncated line saying what it is doing right now (secondLine in nowBar.ts). Tapping this block raises a page with the full text; work left in the background still goes to the background detail when tapped.
  * The "Running" drawn right when send is tapped is also drawn here.
 */
function Now({ detail, task, taskId, list, early, held }: { detail: Parameters<typeof heartbeat>[0]; task: Parameters<typeof heartbeat>[1]; taskId: string; list?: Checklist | null; early?: { from: number; step: EarlyStep; running: boolean } | null; /** the held moment after it stopped running: drawn as the previous moment */ held?: boolean }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  // Say clearly which background item: tapping this block goes to the full detail page (one item goes straight to it, several go to a list first)
  const nav = useNavigation<any>();
  const pieces = stoppable(task?.background);
  const canStop = pieces.length > 0;
  const openBg = () => nav.navigate('Background', pieces.length === 1 ? { taskId, bgId: pieces[0].id } : { taskId });
  const [full, setFull] = useState(false);
  // Content has not been updated yet (just opened, connecting, offline): "Running for 5 min 2 s" stays at that content's time, does not advance, and the small ring does not spin (sync/stale.ts)
  const stale = looksStale(task);
  const now = clockOf(task, useNowEachSecond());
  // Just sent and the computer has not started moving: drawn as if running, timing from the tap on send; once the computer says it is busy it follows the computer, and the timing carries on.
  // After 20 seconds without moving: grey text, the small ring does not spin, and says which step it is stuck at (turns back green once it really moves)
  const ev = early ? earlyView({ key: '', from: early.from, turn0: null, claude0: null, done: false, idle: true }, early.step, early.running, now) : null;
  const real = heartbeat(detail, task, now, tr, ev?.from);
  const beat = real ?? (ev ? (ev.stuck ? tr(stuckKey(ev.stuck)) : tr('proc.beatThinking', { d: durClock(Math.max(0, now - ev.from) / 1000, tr) })) : null);
  const running = detail?.running ?? [];
  const since = running.length === 1 ? Date.parse(running[0].since) : NaN;
  // This turn stopped with background work attached: the first line always says which background item, and does not swap back and forth between "Ran N" and "Background command: ..." depending on whether that command in the detail is in "running"
  const fresh = beat === null ? '' : Number.isFinite(since) && real && !task?.background ? tr('proc.runningFor', { d: durClock((now - since) / 1000, tr) }) : beat;
  const stuck = !real && !!ev?.stuck;
  const gray = stale || stuck;
  // Second line: while the computer has not started moving it writes where it has got to on the spot ("The computer received it and is opening the window", saying what each step is doing; it used to appear only as grey text after 20 seconds);
  // after 20 seconds without moving the first line stays grey saying where it is stuck, and the second line is empty (what ran last turn does not count for this turn)
  const second0: Second = real ? secondLine(detail, list) : ev && !ev.stuck && early && early.step !== 'off' ? { kind: 'step', text: tr(earlyNowKey(early.step)) } : { kind: 'none' };
  // The held moment: drawn as the previous moment, not going empty first
  const last = React.useRef<{ head: string; second: Second }>({ head: '', second: { kind: 'none' } });
  if (!held && fresh) last.current = { head: fresh, second: second0 };
  const head = held ? last.current.head : fresh;
  const second = held ? last.current.second : second0;
  const all = real ? nowPieces(detail, list) : [];
  const canOpen = canStop || all.length > 0;
  const mono = second.kind === 'run';
  const secondText = second.kind === 'none' ? '' : second.kind === 'sum' ? tr('detail.nowSum', { s: foldSummary(second.steps, tr) }) : second.text;
  return (
    <>
      <Pressable
        disabled={!canOpen}
        onPress={() => (canStop ? openBg() : setFull(true))}
        accessible
        accessibilityRole={canOpen ? 'button' : undefined}
        accessibilityLabel={[flat(head), secondText].filter(Boolean).join('，')}
        accessibilityHint={canOpen && !canStop ? tr('detail.nowOpen') : undefined}
        accessibilityLiveRegion="polite"
        style={({ pressed }) => [styles.nowBar, pressed ? { opacity: 0.55 } : null]}
      >
        <View style={styles.nowRow}>
          <Busy color={gray ? t.textSub : t.green} scale={0.75} still={gray} />
          <Text numberOfLines={1} style={{ flexShrink: 1, color: gray ? t.textSub : t.greenText, ...txt.sub, fontWeight: stuck ? '400' : '600', fontVariant: ['tabular-nums'] }}>{flat(head)}</Text>
          {canOpen ? <Sym name="chevron.right" else="chevronRight" size={12} color={t.textSub} /> : null}
        </View>
        {/* The second line always keeps its place: whether there is a command and however long it is, this block is the same height */}
        <View style={[styles.nowRow, styles.nowSecond]}>
          {second.kind === 'none' ? null : (
            <>
              <Text numberOfLines={1} ellipsizeMode="tail" style={[mono ? styles.nowMono : styles.nowText, { flexShrink: 1, color: t.textSub }]}>
                {mono ? `$ ${secondText}` : secondText}
              </Text>
              {(second.kind === 'run' || second.kind === 'agent') && second.more > 0 ? <Text style={[styles.nowText, { color: t.textSub }]}>{tr(second.kind === 'agent' ? 'detail.nowMoreHelpers' : 'detail.nowMore', { count: second.more })}</Text> : null}
            </>
          )}
        </View>
      </Pressable>
      {/* Tap to open the full text: commands with syntax colours (the same command box as the background detail), all of them listed */}
      <Sheet visible={full} onDismiss={() => setFull(false)} title={tr('detail.nowSheetTitle')}>
        <View style={{ gap: 10 }}>
          {all.map((x, i) =>
            x.kind === 'run' || x.kind === 'ran' ? (
              <TermBlock key={`${i}-${x.text}`} command={x.text} lines={40} note={x.kind === 'ran' ? tr('detail.nowJustRan') : undefined} />
            ) : (
              <View key={`${i}-${x.text}`} style={{ gap: 2 }}>
                <Text style={[styles.small, { color: t.textSub }]}>{tr(x.kind === 'agent' ? 'proc.stepAgent' : 'detail.nowStep')}</Text>
                <Text style={{ color: t.text, ...txt.body }}>{x.text}</Text>
              </View>
            ),
          )}
        </View>
      </Sheet>
    </>
  );
}

/** The window stopped and is not open: it will not carry on by itself; say clearly how things stand now and what happens if you speak. */
function Rest({ title, hint }: { title: string; hint?: string }) {
  const t = useTheme();
  return (
    <View style={{ gap: 2 }}>
      <Text style={{ color: t.textBody, ...txt.sub, fontWeight: '600' }}>{title}</Text>
      {hint ? <Text style={{ color: t.textSub, ...txt.sub }}>{hint}</Text> : null}
    </View>
  );
}

/**
  * Where it has got to, one card, redone after the home page "in progress" card:
  * the card header is the same as the home page card: on the left the same large ring showing how many steps are done, on the right bold "Step N in progress" and the words of that step below; ring, font size, colours and spacing use the same set as the home page card (Dial and styles in HomeRows).
  * Each step below is strung vertically on a thin line: done is a green tick with faded text, in progress is a green spinner with bold text, not done is a hollow thin ring. Always fully expanded, scrolls with the whole page, with no scroll bar of its own.
  * "Changed N files" is a separate row, tap to see the changes.
 */
export function ChecklistCard({ list, live, still, offlineAt, where, onDiff }: { list?: Checklist | null; live: boolean; still?: boolean; offlineAt?: string; where?: string | null; onDiff?: () => void }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const items = list?.items ?? [];
  const at = items.findIndex((i) => i.status === 'in_progress');
  // The ring shows how many steps are done; the step in progress does not count
  const n = items.filter((i) => i.status === 'completed').length;
  // With no checklist and no changes to see, it is only one sentence and is not drawn as a card
  if (!items.length && !onDiff) return <Text style={[styles.small, { color: t.textSub, ...txt.sub }]}>{where}</Text>;
  const spin = live && !still;
  const title = at >= 0 ? tr('detail.stepNow', { n: at + 1 }) : n === items.length ? tr('detail.allDone') : list ? doneLine(list, tr) : '';
  const stepText = at >= 0 ? items[at].text.split(/\r?\n/).join(' ') : undefined;
  return (
    <View style={rowCard(t)}>
      {list && items.length ? (
        <>
          {/* Card header: the same set as the home page "in progress" row (large ring on the left, bold title, grey text for the step) */}
          <View accessible accessibilityRole="header" accessibilityLabel={[tr('detail.checklist'), doneLine(list, tr), title, stepText].filter(Boolean).join(' ')} style={[homeStyles.row, styles.clHead]}>
            <Dial ring={{ n, total: items.length }} color={dialColor(!live && at >= 0, false)} />
            <View style={homeStyles.mid}>
              <Text style={[homeStyles.title, { color: t.text, fontWeight: '700' }]}>{title}</Text>
              {stepText ? <Text numberOfLines={2} style={[homeStyles.sub, { color: t.textSub }]}>{stepText}</Text> : null}
              {offlineAt ? <Text style={[homeStyles.sub, { color: t.textSub }]}>{tr('detail.checklistAt', { time: offlineAt })}</Text> : null}
            </View>
          </View>
          <View style={styles.clList}>
            {items.map((x, i) => {
              const doing = x.status === 'in_progress';
              const done = x.status === 'completed';
              const first = i === 0;
              const last = i === items.length - 1;
              return (
                <View key={`${i}-${x.id}`} style={styles.clStep}>
                  {/* A thin line strings each step vertically: from below the previous step's circle to above the next step's circle */}
                  <View style={styles.clRail}>
                    <View style={[styles.clLine, { backgroundColor: first ? 'transparent' : t.separator }]} />
                    <View style={styles.clMark}>
                      {doing && spin ? (
                        <Busy color={t.green} scale={0.78} />
                      ) : done ? (
                        <Sym name="checkmark.circle.fill" else="checkTiny" size={19} weight="regular" color={t.green} />
                      ) : (
                        <Sym name={doing ? 'circle.inset.filled' : 'circle'} else={doing ? 'checkTiny' : 'chevronRight'} size={19} weight="regular" color={doing ? t.green : t.chevron} />
                      )}
                    </View>
                    <View style={[styles.clLine, styles.clFill, { backgroundColor: last ? 'transparent' : t.separator }]} />
                  </View>
                  {/* The step in progress is no longer bold but green text (the same colour as the green circle beside it): bold text is wider, so switching steps could wrap an extra line and make the card taller;
                                            reserving space for bold would leave a blank line under other steps. Only the colour changes, so the card neither grows taller nor leaves a gap when the step changes */}
                  <Text style={[styles.clText, { color: done ? t.textSub : doing ? t.greenText : t.text }]}>{x.text}</Text>
                </View>
              );
            })}
          </View>
        </>
      ) : null}
      {list && items.length && where ? <View style={{ height: StyleSheet.hairlineWidth, backgroundColor: t.separator, marginLeft: 18 }} /> : null}
      {where ? (
        <Pressable accessibilityRole="button" accessibilityHint={onDiff ? tr('detail.viewDiff') : undefined} disabled={!onDiff} onPress={onDiff} style={({ pressed }) => [styles.changes, { opacity: pressed ? 0.5 : 1 }]}>
          <Text style={{ flex: 1, color: t.textBody, ...txt.sub }}>{where}</Text>
          {onDiff ? <Sym name="chevron.right" else="chevronRight" size={11} color={t.textSub} /> : null}
        </Pressable>
      ) : null}
    </View>
  );
}

/** Commands with a description we wrote, which come first in the list (keys of slash.cmd in the language files, the same copy as the Mac) */
const DESCRIBED_SLASH = Object.keys(en.slash.cmd);

const styles = StyleSheet.create({
  // Images pending above the composer (PickedStrip, same as the new-task page)
  files: { paddingHorizontal: 14, paddingTop: 6 },
  upDot: { minWidth: 20, height: 20, borderRadius: 10, paddingHorizontal: 4, alignItems: 'center', justifyContent: 'center' },
  upRing: { position: 'absolute', right: 6, bottom: 6, width: 24, height: 24, borderRadius: 12, alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(0,0,0,0.38)' },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  wrap: { paddingHorizontal: 18, gap: 16 },
  // One entry in the conversation (possibly with a date row above): a block of its own, so it is easy to remember where it is
  row: { gap: 16 },
  mono: { fontFamily: MONO, ...txt.mono },
  foldRow: { flexDirection: 'row', alignItems: 'center', gap: 4, alignSelf: 'flex-start' },
  newBelow: { position: 'absolute', right: 14 },
  bubble: { paddingHorizontal: 15, paddingVertical: 11 },
  bubbleMe: { maxWidth: '84%', borderRadius: 22, borderCurve: 'continuous' },
  bubbleText: { ...txt.body },
  small: { ...txt.tiny },
  // Checklist card (after the home page "in progress" card): the card header uses the home page row's row, mid, title, sub; steps use a 24-wide column for the circle, with a thin line stringing them vertically
  clHead: { paddingBottom: 6 },
  clList: { paddingLeft: 31, paddingRight: 18, paddingBottom: 12 },
  clStep: { flexDirection: 'row', gap: 12, alignItems: 'stretch' },
  clRail: { width: 24, alignItems: 'center' },
  clLine: { width: StyleSheet.hairlineWidth * 2, height: 6 },
  clFill: { flex: 1, minHeight: 6 },
  clMark: { width: 24, height: 22, alignItems: 'center', justifyContent: 'center' },
  clText: { flex: 1, ...txt.body, paddingTop: 6, paddingBottom: 6 },
  sentFiles: { alignItems: 'flex-end', gap: 6, maxWidth: '84%' },
  fileChip: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 14, paddingVertical: 10, borderRadius: 18, borderCurve: 'continuous', maxWidth: '100%' },
  changes: { flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 52, paddingHorizontal: 18 },
  decide: { padding: 18, paddingTop: 16, gap: 6 },
  dock: { borderRadius: 28, borderCurve: 'continuous' },
  // The "Running" block: fixed two lines high, the second line always keeps its place
  nowBar: { height: 52, paddingHorizontal: 14, marginBottom: 6, justifyContent: 'center', gap: 3 },
  nowRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  nowSecond: { height: 18, paddingLeft: 28, gap: 6 },
  nowMono: { fontFamily: MONO, ...txt.mono },
  nowText: { ...txt.tiny },
  ask: { padding: 18, gap: 12 },
  input: { minHeight: 46, maxHeight: 188, paddingHorizontal: 18, paddingTop: 13, paddingBottom: 4, ...txt.body, textAlignVertical: 'top' },
  foot: { flexDirection: 'row', alignItems: 'center', gap: 2, paddingLeft: 8, paddingRight: 8, paddingBottom: 8 },
  quote: { borderRadius: 14, padding: 12, ...txt.body, overflow: 'hidden' },
  playSep: { marginTop: 8, paddingTop: 8, borderTopWidth: 1 },
  miniPill: { borderRadius: 10, paddingHorizontal: 8, paddingVertical: 2 },
  bottom: { position: 'absolute', left: 0, right: 0, bottom: 0, paddingHorizontal: 10, paddingTop: 22 },
  fadeTop: { position: 'absolute', left: 0, right: 0, top: 0, height: 22 },
  solidBelow: { position: 'absolute', left: 0, right: 0, top: 22, bottom: 0 },
});

/**
  * A branched-off task, the fixed row under the conversation page's top bar "↳ Branched off from "{parent}" ›": visible as soon as you come in (the conversation opens at the latest position, so placing it at the very top of the conversation would not be seen),
  * tapping goes to the parent's conversation page.
  * Looks like the line on the card: the system's turning small arrow, the parent's name bold and black, only the name truncated if too long; a small arrow on the right says it can be tapped. Not a glass button, just one line of text.
 */
function FromBar({ name, onPress }: { name: string; onPress: () => void }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const { before, after } = splitAround((n) => tr('split.from', { name: n }));
  const words = { ...txt.tiny, color: t.textBody };
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={tr('split.from', { name })} hitSlop={{ top: 6, bottom: 6 }} onPress={onPress} style={({ pressed }) => [fromBar.row, { opacity: pressed ? 0.5 : 1 }]}>
      <View style={fromBar.icon}><Sym name="arrow.turn.down.right" else="chevronRight" size={11} weight="semibold" color={t.textBody} /></View>
      {before ? <Text style={words}>{before}</Text> : null}
      <Text numberOfLines={1} style={[words, { color: t.text, fontWeight: '600', flexShrink: 1 }]}>{name}</Text>
      {after ? <Text style={words}>{after}</Text> : null}
      <View style={fromBar.chev}><Sym name="chevron.right" else="chevronRight" size={9} weight="semibold" color={t.textSub} /></View>
    </Pressable>
  );
}

const fromBar = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', maxWidth: '100%', minHeight: 30, paddingHorizontal: 6 },
  icon: { width: 15, marginRight: 3, alignItems: 'center' },
  chev: { marginLeft: 4 },
});
