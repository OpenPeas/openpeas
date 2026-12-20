// A one-person chat: like an ordinary chat app.
// - Top bar: back, the other person's name (tap for their profile; no avatar), '···' on the right for the chat info page (ChatInfoScreen: search, mute, pin, clear, report…).
// - Top box: unfinished things (data from people/askBox.ts); not shown at all if there are none; does not scroll with the chat.
// - The main thread holds only what people said: every message has an avatar on both sides, top-aligned, the bubble has a small tail towards the avatar; the clone's words use the owner's avatar, a light green bubble, and a small line above.
// - Composer: one line: a round button on the left for who answers him (the three tiers, only once the clone has been opened), the box (microphone inside),
//   hand off, and '+' that turns into send once something is typed. '+' and the round button open a panel where the keyboard was. No model. A sent message appears at once, delivery happens in the background.
// - Long press: copy; your own can be recalled within two minutes; the other person's can be reported (with that message attached). Indecent text is covered first; on iPhone nude images are blurred first.
// Layout is in people/chatView.ts (tested), send and receive in people/core.ts (tested); this page only displays.
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Animated, AppState, Dimensions, Easing, FlatList, Image, Keyboard, LayoutAnimation, Modal, PermissionsAndroid, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View, type KeyboardEvent } from 'react-native';
import { useTranslation } from 'react-i18next';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { launchCamera, launchImageLibrary, type Asset } from 'react-native-image-picker';
import { pick, keepLocalCopy, isErrorWithCode, errorCodes } from '@react-native-documents/picker';
import { useRaised, useTheme } from '../../theme/ThemeProvider';
import { txt } from '../../theme/tokens';
import { Avatar } from '../../ui/Avatar';
import { Drop } from '../../ui/gel';
import { ProgressRing } from '../../ui/ProgressRing';
import { Sheet } from '../../ui/Sheet';
import { Group, Row } from '../../ui/primitives';
import { animateNextLayout, PillButton, Spinner, useConfirm, useReduceMotion } from '../../ui/kit';
import { useIsFocused } from '@react-navigation/native';
import { RowButton } from '../pane/HomeRows';
import { justSent } from '../ask/nav.ts';
import { Toast, useToast } from '../../voice/ui';
import { warmBg } from '../ask/parts';
import { ComposerIcon } from '../../ui/composer';
import { useDraft } from '../../ui/drafts.ts';
import { useWriteVoice } from '../../ui/WriteField';
import { DictationBar } from '../../voice/dictate';
import { EntrustIcon } from '../../ui/EntrustIcon';
import { copyText, haptic, Sym } from '../../ui/native';
import type { MenuItem } from '../../ui/native/menuView';
import { NativeMenu } from '../../ui/native/menuView';
import { keyboardLift } from '../../ui/keyboardLift.ts';
import { useTyped } from '../../ui/quietTyping.ts';
import { noOrphan } from '../../ui/fmt.ts';
import { nameOf, type ContactView } from '../../people/model.ts';
import { people, peopleSnapshot, pullPeopleNow, setOpenPeer, usePeople } from '../../people/store.ts';
import { chat, fileOf, useChat, type Pending } from '../../people/chat.ts';
import { buildRows, fileSize, reachLine, type ChatRow } from '../../people/chatView.ts';
import { askTitle, BOX_MAX, boxRows, canEntrust, chatAsks, entrust, onAsksChanged, openAsk, type AskBoxRow } from '../../people/askBox.ts';
import { isSensitiveImage, previewFile } from '../../people/native.ts';
import { askBook, askProblem, chatShown, leaveToast, revealWords, saidNoteOf, takeToast, withAskLines } from '../../people/ask/app.ts';
import type { SaidNote } from '../../people/ask/view.ts';
import type { ChatMsg, FileRef } from '../../people/repo.ts';
import type { ReportReason } from '../../people/api.ts';
import type { Picked } from '../../sync/upload.ts';
import { Check, CodeWrongLine, KeyChangedLine, Radio, REASONS, recentTalkWith } from './ContactProfileScreen';
import { rejectSources } from '../ask/reviewWire';
import { clone, cloneBox, cloneReachable, useCloneChat, useCloneLook } from '../../people/cloneApp.ts';
import { besideCard, cardState, madeView, shownCard, type ShownCard } from '../../people/cloneCard.ts';
import { withReportLines, withTierLines } from '../../people/tierLog.ts';
import { aimNext, tierLine, tierNow, type Aim, type CloneLook, type Pending as Drafted, type Telling } from '../../people/clone.ts';
import { reportBody, withRecent } from '../../people/report.ts';
import { CardView, CloneStrip, LinkText, TierChoices } from './cloneParts';

const AV = 36;
const MAX_LEN = 4000;

function fromAsset(a: Asset): Picked | null {
  if (!a.uri) return null;
  return { uri: a.uri, name: a.fileName ?? 'photo.jpg', size: a.fileSize ?? 0, mime: a.type ?? 'image/jpeg', kind: 'image' };
}

type Line = ChatRow | { kind: 'pending'; key: string; p: Pending } | { kind: 'telling'; key: string; x: Telling };

export function ContactChatScreen({ navigation, route }: { navigation: any; route: any }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const insets = useSafeAreaInsets();
  const id: string = route.params?.id;
  // coming in from the recap: stay on the card the clone made (the 'not done' report), only once
  const focus: string | undefined = route.params?.focus;
  // iPad // on iPad two-column it sits in the right column of the contacts page (no back; after delete or block the right column swaps itself); on the phone it is a pushed full page
  const inPane = !navigation?.setOptions;
  const c = usePeople((s) => s.data.contacts.find((x) => x.account_id === id));
  const me = usePeople((s) => s.data.me);
  const myEmail = usePeople((s) => s.email);
  const st = useChat(id);
  // half-typed text stays with this person (still there after leaving and coming back; text transcribed from the microphone is also put in after leaving)
  const [draft, setDraft] = useDraft<string>(`contact-say:${id}`, '', (x) => !x);
  const input = useRef<TextInput>(null);
  const changeRef = useRef<(x: string) => void>(() => {});
  const keys = useTyped((x) => changeRef.current(x));
  // clone parts: when the clone is not awakened these are all empty, and this page is as before
  const look = useCloneLook();
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);
  const cl = useCloneChat(id, now);
  // who this line in the composer goes to and which question it answers: fixed the moment typing starts, a new one arriving midway does not change it (people/clone.ts aimNext)
  const [aim, setAim] = useState<Aim | null>(null);
  // the panel where the keyboard was: '+' tiles or the three tiers; tapping the box brings the keyboard back
  const [panel, setPanel] = useState<null | 'plus' | 'tier'>(null);
  const closePanel = () => setPanel(null);
  const togglePanel = (x: 'plus' | 'tier') => {
    if (panel === x) {
      setPanel(null);
      return input.current?.focus();
    }
    Keyboard.dismiss();
    animateNextLayout();
    setPanel(x);
  };
  const [reportOf, setReportOf] = useState<ChatMsg | null>(null);
  const [menuOf, setMenuOf] = useState<{ m: ChatMsg; items: MenuItem[] } | null>(null);
  // tapping 'recorded in version N': change it back, view this version
  const [noteOf, setNoteOf] = useState<SaidNote | null>(null);
  const [toast, say] = useToast();
  const voice = useWriteVoice({ setText: (f) => setDraft(f), onNote: (k) => say(tr(k)), keep: true });
  const confirm = useConfirm();

  // while this page is open: their messages add no unread count, and my other devices count them as seen too
  useEffect(() => {
    setOpenPeer(id);
    return () => setOpenPeer(null);
  }, [id]);
  // while this page is open fetch fresh data myself: on open, on return to the foreground, every 10 seconds (normally the doorbell does it, people/store.ts; a phone not connected to a computer has no relay connection, so this covers a lost doorbell)
  useEffect(() => {
    pullPeopleNow();
    const timer = setInterval(() => AppState.currentState === 'active' && pullPeopleNow(), 10_000);
    const sub = AppState.addEventListener('change', (a) => a === 'active' && pullPeopleNow());
    return () => {
      clearInterval(timer);
      sub.remove();
    };
  }, [id]);
  // after delete or block this page is still in the stack: go back
  useEffect(() => {
    if (!c && !inPane) navigation.goBack();
  }, [c, navigation, inPane]);

  // top box
  const [asksTick, setAsksTick] = useState(0);
  useEffect(() => onAsksChanged(() => setAsksTick((n) => n + 1)), []);
  const asks = useMemo(() => chatAsks(id), [id, asksTick]);
  // the 'finished' rows: once shown here they count as seen, remembered when leaving this page, and not shown next time
  const doneShown = useRef(new Set<string>());
  useEffect(() => {
    for (const a of asks) if (a.done) doneShown.current.add(a.ask_id);
  }, [asks]);
  useEffect(() => {
    const seen = () => {
      for (const x of doneShown.current) void askBook()?.doneSeen(x);
      doneShown.current.clear();
    };
    const off = navigation.addListener?.('blur', seen);
    return () => (off?.(), seen());
  }, [navigation]);
  // the line left when returning from the hand-off pages ('sent to {name}'); tells them who is currently shown (the chat in the iPad right column is not in the page stack)
  useEffect(() => chatShown(id), [id]);
  useEffect(() => {
    const x = takeToast(id);
    if (x) say(x);
  }, [id, asksTick, say]);
  // the ask ledger cannot be written or read: say so
  const seenProblem = useRef(askProblem().n);
  useEffect(() => {
    const p = askProblem();
    if (seenProblem.current === p.n) return;
    seenProblem.current = p.n;
    say(tr(p.key));
  }, [asksTick, tr, say]);

  // keyboard: iOS works out how much to give up (same as the task chat page, ui/keyboardLift.ts); the Android window shrinks itself
  const [lift, setLift] = useState(0);
  // how tall the keyboard was last time: the panel takes its place at the same height (a typical one before the keyboard has been up)
  const kbH = useRef(0);
  useEffect(() => {
    if (Platform.OS !== 'ios') return;
    const move = (e: KeyboardEvent, hide = false) => {
      const win = Dimensions.get('window').height;
      const next = hide ? 0 : keyboardLift(e?.endCoordinates, win, win);
      if (next === null) return;
      if (e?.duration) LayoutAnimation.configureNext({ duration: e.duration, update: { duration: e.duration, type: LayoutAnimation.Types.keyboard } });
      if (!hide && e?.endCoordinates?.height > 100) kbH.current = e.endCoordinates.height;
      setLift(next);
    };
    const subs = [Keyboard.addListener('keyboardWillShow', (e) => move(e)), Keyboard.addListener('keyboardWillChangeFrame', (e) => move(e)), Keyboard.addListener('keyboardWillHide', (e) => move(e, true))];
    return () => subs.forEach((x) => x.remove());
  }, []);

  const name = c ? nameOf(c) : '';
  const { rows, added, made } = useMemo(() => {
    // card the clone makes on the spot: keep only the last one of the same kind (people/cloneCard.ts madeView)
    const made = madeView(st.msgs, now);
    // the notice they said about an ask not accepted, or a centered grey line, added to the thread by time
    const x = withAskLines(id, made.list, st.msgs.length >= 80);
    // M3c// when I sent back, the sentence I said gets the small line '{title} · you sent back N'
    const back = rejectSources(x.msgs, tr);
    // clone switched on or off: a grey line only I can see
    const tiered = withTierLines(id, x.msgs, c?.tierLog, st.msgs.length >= 80, tr);
    // the stretches the clone chatted on my behalf: a grey line where each chat ended
    const all = withReportLines(id, tiered, cl.reports, st.msgs.length >= 80, tr);
    return { rows: buildRows(all, { now, peerName: name, askTitle, gapAt: st.gapAt, sourceOf: (m) => x.source.get(m) ?? back.get(m) }, tr), added: x.source, made };
  }, [id, st.msgs, st.gapAt, now, name, tr, asksTick, c?.tierLog, cl.reports]);
  // laid out upside down (newest at the bottom, opens at the newest, swipe up to read earlier)
  // when each of their messages waits for their approval, the bottom line: their clone is thinking how to reply (does not say who is being waited for)
  const think = cl.thinking && !st.pending.length ? tr(cl.thinking === 'now' ? 'contactChat.thinkNow' : 'contactChat.thinkOwner', { name }) : null;
  const lines: Line[] = useMemo(() => [...rows, ...st.pending.map((p) => ({ kind: 'pending' as const, key: p.id, p })), ...cl.sending.map((x) => ({ kind: 'telling' as const, key: x.id, x })), ...(think ? [{ kind: 'note' as const, key: 'thinking', text: think }] : [])].reverse(), [rows, st.pending, cl.sending, think]);
  // the tidy-up cards for things handed in (counts from any phone)
  // eslint-disable-next-line react-hooks/exhaustive-deps -- asksTick: recompute when the ask ledger changes
  const handed = useMemo(() => new Set([...(askBook()?.asks.values() ?? [])].flatMap((r) => (r.mine && r.peer === id && typeof r.f.fields.card_id === 'string' ? [r.f.fields.card_id] : []))), [id, asksTick]);

  const list = useRef<FlatList<Line>>(null);
  const focusedOn = useRef<string | null>(null);
  const readBack = st.ready && st.more ? st.loadMore : null;
  useEffect(() => {
    if (!focus || focusedOn.current === focus) return;
    const i = lines.findIndex((x) => 'm' in x && (x as { m?: { msg_id?: string } }).m?.msg_id === focus);
    // picked in 'Search chat history' and further back than what is loaded: read further back until it is there (or nothing more)
    if (i < 0) return void readBack?.();
    focusedOn.current = focus;
    requestAnimationFrame(() => list.current?.scrollToIndex({ index: i, viewPosition: 0.5, animated: false }));
  }, [focus, lines, readBack]);

  if (!c) return <View style={{ flex: 1, backgroundColor: t.grouped }} />;
  // above the composer: cannot receive (on top), waiting for 'got it' after a device change, some that failed the check; if several apply, all are shown
  const reach = reachLine(c.reach, name, tr);
  const warn = c.keyWarn ? tr('contactChat.keyWarn', { name }) : null;
  // the line they asked the clone and it could not answer: if the clone can forward it, it forwards (and remembers); offline, asleep, or this phone cannot hand it over, what is sent is what I said myself
  const relay = look === 'online' && tierNow(c, look) !== 'me' && cloneReachable();
  const fresh: Aim = cl.question ? (relay ? { to: 'answer', notice: cl.question } : { to: 'self', notice: cl.question }) : { to: 'self' };
  const to = aim ?? fresh;
  const change = (x: string) => {
    setDraft(x);
    setAim((was) => aimNext(was, x, fresh));
  };
  changeRef.current = change;
  const done = () => {
    keys.sent();
    setDraft('');
    setAim(null);
  };
  const send = () => {
    const s = draft.trim();
    if (!s) return;
    if (to.to === 'redo') {
      if (clone.redo(to.telling.id, s)) return done();
      // the computer has just received it: cannot be changed, the typed text stays
      setAim({ to: 'self' });
      return say(tr('clone.redoLate'));
    }
    // once decided, that question and that line are still there: follow the decision; if not handed over (this phone is not connected to that computer) the text stays
    if (to.to === 'answer' && cl.question?.id === to.notice.id) return clone.answer(to.notice.id, s) ? done() : undefined;
    if (to.to === 'edit' && cloneBox().pendings[to.pending.id]) {
      // with a card or file, after the edit it still counts as the clone's words (the quote goes along), others count as what I said myself
      if (to.pending.card || to.pending.files?.length) return clone.approve(to.pending.id, s) ? done() : undefined;
      clone.drop(to.pending.id);
    }
    done();
    void chat.sendText(id, s);
  };
  const editDraft = (p: Drafted) => {
    setAim({ to: 'edit', pending: p });
    setDraft(p.text);
    write();
  };
  const redo = (x: Telling) => {
    setAim({ to: 'redo', telling: x });
    setDraft(x.text);
    write();
  };
  // the intro page the clone made for me, I can delete it myself (confirm once, same as on the web)
  const deletePage = async (pageId: string) => {
    if (!(await confirm({ title: tr('clone.pageDeleteTitle'), body: tr('clone.pageDeleteSub'), confirm: tr('clone.pageDelete'), feel: 'done' }))) return;
    const no = await clone.deletePage(pageId);
    if (no) say(no);
  };
  const write = () => input.current?.focus();
  const onCard = (m: ChatMsg, card: ShownCard) => {
    if (card.kind === 'ask_card') void clone.handAsk(id, card).then((ok) => ok || say(tr('ask.notSaved')));
    else if (card.kind === 'intro_card' && m.card) clone.handIntro(id, card, m.card, name);
  };

  const longPress = (m: ChatMsg, side: 'left' | 'right'): MenuItem[] => {
    const items: MenuItem[] = [];
    if (m.text && !m.unknown && !(m.masked && !m.revealed)) items.push({ id: 'copy', title: tr('common.copy'), symbol: 'doc.on.doc' });
    if (side === 'right' && !added.has(m.msg_id) && chat.canRetract(m)) items.push({ id: 'retract', title: tr('contactChat.retract'), symbol: 'arrow.uturn.backward', feel: 'done' });
    if (side === 'left') items.push({ id: 'report', title: tr(m.by === 'clone' ? 'contactChat.reportClone' : 'contactChat.report'), symbol: 'exclamationmark.bubble', danger: true });
    return items;
  };
  const onMenu = async (m: ChatMsg, k: string) => {
    setMenuOf(null);
    if (k === 'copy' && m.text) copyText(m.text);
    else if (k === 'report') setReportOf(m);
    else if (k === 'retract') {
      const r = await chat.retract(m.msg_id);
      if (r === 'too_late') say(tr('contactChat.tooLate'));
      else if (r === 'net') say(tr('contactChat.retractNet'));
    }
  };

  const pickMedia = async (camera: boolean) => {
    setPanel(null);
    const opts = { mediaType: 'photo' as const, selectionLimit: camera ? 1 : 9, maxWidth: 2000, maxHeight: 2000, quality: 0.8 as const };
    if (camera && Platform.OS === 'android' && (await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.CAMERA).catch(() => null)) !== PermissionsAndroid.RESULTS.GRANTED) return say(tr('attach.noPermission'));
    const res = camera ? await launchCamera(opts) : await launchImageLibrary(opts);
    if (res.didCancel) return;
    if (res.errorCode) return say(res.errorCode === 'camera_unavailable' ? tr('attach.noCamera') : res.errorCode === 'permission' ? tr('attach.noPermission') : tr('attach.upload_failed'));
    const list = (res.assets ?? []).map(fromAsset).filter((x): x is Picked => !!x);
    if (list.length) chat.sendFiles(id, list);
  };
  const pickFile = async () => {
    setPanel(null);
    try {
      const [doc] = await pick();
      const [copy] = await keepLocalCopy({ files: [{ uri: doc.uri, fileName: doc.name ?? 'file' }], destination: 'cachesDirectory' });
      if (copy.status !== 'success') return say(tr('attach.upload_failed'));
      const size = doc.size ?? 0;
      if (size > 100 * 1024 * 1024) return say(tr('attach.too_large'));
      if (size === 0) return say(tr('attach.empty'));
      chat.sendFiles(id, [{ uri: copy.localUri, name: doc.name ?? 'file', size, mime: doc.type ?? 'application/octet-stream', kind: 'file' }]);
    } catch (e) {
      if (isErrorWithCode(e) && e.code === errorCodes.OPERATION_CANCELED) return;
      say(tr('attach.upload_failed'));
    }
  };

  // tapping the small line under that message: for mine two lines appear (change it back, view this version), for theirs go straight to that version, one that failed to read is read again
  const onNote = (x: SaidNote) => {
    if (x.act === 'menu') setNoteOf(x);
    else if (x.act === 'full' && x.ask_id) navigation.navigate('AskFull', { id: x.ask_id, v: x.version });
  };

  const meName = me?.name || (myEmail ?? '');
  // the letter on the avatar is the same as in the contact list and profile page, using their own name (not the nickname I gave)
  const avatarName = c.name || c.publicName;
  const toProfile = () => navigation.navigate('ContactProfile', { id });
  const avatarOf = (side: 'left' | 'right') => (side === 'left' ? <Pressable accessibilityRole="button" accessibilityLabel={tr('contactChat.avatar', { name })} onPress={toProfile} hitSlop={4}><Avatar name={avatarName} email={c.email} photo={c.avatar} uri={c.publicAvatarUrl} size={AV} /></Pressable> : <Avatar name={meName} email={myEmail} photo={me?.avatar ?? null} size={AV} />);

  const renderLine = ({ item }: { item: Line }) => {
    if (item.kind === 'time') return <Text style={[styles.center, { color: t.textSub }]}>{item.text}</Text>;
    if (item.kind === 'note') return <Text style={[styles.center, styles.note, { color: t.textSub }]}>{item.text}</Text>;
    if (item.kind === 'pending') return <PendingBubble p={item.p} avatar={avatarOf('right')} stuck={c.reach === 'unreachable'} />;
    if (item.kind === 'telling') return <TellingBubble x={item.x} avatar={avatarOf('right')} onRedo={() => redo(item.x)} onDrop={() => clone.redo(item.x.id) || say(tr('clone.redoLate'))} />;
    // after a change and redo, the earlier 'done' card keeps only its sentence
    const shown = item.cover || made.old.has(item.m.msg_id) ? null : shownCard(item.m.card);
    // 'working' with no news for ten minutes is turned into 'this did not get made'
    const card = shown?.kind === 'build_run' && made.stale.has(item.m.msg_id) ? { ...shown, failed: true } : shown;
    const shot = card?.kind === 'build_run' || card?.kind === 'build_done' ? made.shots.get(item.m.msg_id) : undefined;
    const items = longPress(item.m, item.side);
    return (
      <Bubble
        row={item}
        name={name}
        avatar={avatarOf(item.side)}
        stuck={c.reach === 'unreachable'}
        items={items}
        onMenuPick={(k) => onMenu(item.m, k)}
        onLongPress={() => items.length && (haptic('pick'), setMenuOf({ m: item.m, items }))}
        onSource={(askId) => openAsk(navigation, askId)}
        onOpenFailed={() => say(tr('contactChat.openFailed'))}
        note={saidNoteOf(item.m)}
        onNote={onNote}
        card={card}
        hideFiles={card?.kind === 'build_run' || card?.kind === 'build_done' || made.old.has(item.m.msg_id)}
        cardView={card ? <CardView c={card} mine={item.side === 'right'} shot={shot ? <Shot f={shot} /> : null} state={cardState(item.m, st.msgs, handed)} name={name} onSay={(x) => clone.pick(item.m.msg_id) && void chat.sendText(id, x)} onWrite={write} onHand={() => onCard(item.m, card)} gone={card.kind === 'build_done' && !!card.page_id && !!cloneBox().gonePages[card.page_id]} onDelete={deletePage} /> : null}
        quiet={cl.quiet}
        onQuiet={() => clone.noBroadcast(id)}
      />
    );
  };

  // the top bar shows only the name, no avatar (each message already has one beside it); which tier is now the round button at the left of the composer
  const tiered = !!tierLine(c, look);
  const topH = insets.top + 56;
  const panelH = Math.max(220, (kbH.current || 300) - insets.bottom);
  return (
    <View style={{ flex: 1, backgroundColor: t.grouped }}>
      <View style={{ height: topH }} />
      <AskBox rows={asks} onOpen={(a) => openAsk(navigation, a.ask_id, a.urgent)} />
      <FlatList
        ref={list}
        inverted
        data={lines}
        // not measured that far yet: scroll by the estimated height first, then align once measured (stay on the card the recap pointed to)
        onScrollToIndexFailed={(e) => {
          list.current?.scrollToOffset({ offset: e.averageItemLength * e.index, animated: false });
          setTimeout(() => list.current?.scrollToIndex({ index: e.index, viewPosition: 0.5, animated: false }), 80);
        }}
        keyExtractor={(x) => x.key}
        renderItem={renderLine}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="interactive"
        onEndReachedThreshold={0.4}
        onEndReached={() => st.msgs.length >= 80 && void st.loadMore()}
        // when there is little text, start from the top and do not stick to the bottom (the list is upside down, hence flex-end)
        contentContainerStyle={{ paddingHorizontal: 12, paddingVertical: 10, flexGrow: 1, justifyContent: 'flex-end' }}
        // with the list upside down the 'empty' sentence must also be turned back
        // a person from the web: the top says our server can see this path (protocol-people section 9 item 4)
        ListFooterComponent={c.web ? <Text style={[styles.center, styles.note, { color: t.textSub }]}>{noOrphan(tr('clone.webNote', { name }))}</Text> : null}
        ListEmptyComponent={st.ready && !c.web ? <Text style={[styles.center, styles.empty, { color: t.textSub, transform: [{ scaleY: -1 }] }]}>{tr('contactChat.empty')}</Text> : null}
      />
      {/* bottom: the box sits 8 above the home indicator area */}
      <View style={{ paddingHorizontal: 8, paddingBottom: panel ? 8 : lift > 0 ? lift + 8 : insets.bottom + 8 }}>
        {reach ? <Text style={[styles.center, { color: t.textSub, paddingBottom: 6 }]}>{noOrphan(reach)}</Text> : null}
        {c.codeWrong ? <CodeWrongLine name={name} /> : c.keyChanged ? <KeyChangedLine id={id} name={name} /> : null}
        {warn ? <Text style={[styles.center, { color: t.textSub, paddingBottom: 6 }]}>{noOrphan(warn)}</Text> : null}
        <CloneStrip x={cl} name={name} aim={to} typing={!!draft} relay={relay} gone={!!c.web?.gone} editOpen={to.to === 'edit' && !!cloneBox().pendings[to.pending.id]} onEdit={editDraft} onDrop={(p) => clone.drop(p.id)} onWrite={write} />
        {/* they deleted their account and this conversation: the messages stay, but nothing more can be sent */}
        {c.web?.gone ? <Text style={[styles.center, { color: t.textSub }]}>{noOrphan(tr(c.web.gone === 'chat' ? 'clone.leftNote' : 'clone.goneNote'))}</Text> : voice.dict.phase.kind !== 'idle' ? (
          <View style={[styles.dictate, { backgroundColor: t.card }]}>
            <DictationBar d={voice.dict} />
          </View>
        ) : (
          <>
          {/* who answers him now: one line of words above the composer, its 'Change' opens the three tiers where the keyboard was (no name in it, a name can be any length) */}
          {tiered ? <WhoLine c={c} look={look} open={panel === 'tier'} onPress={() => togglePanel('tier')} /> : null}
          {/* one line: the box (microphone inside on the right) | hand off | '+'; no send button, the keyboard's return key sends */}
          <View style={styles.bar}>
            <View style={[styles.box, { backgroundColor: t.card }]}>
              {/* draw the placeholder ourselves: the system placeholder that does not fit wraps to two lines, so an empty composer would be two lines tall; here one line that does not fit is cut with an ellipsis */}
              {draft ? null : (
                <View pointerEvents="none" importantForAccessibility="no-hide-descendants" accessibilityElementsHidden style={styles.hint}>
                  <Text numberOfLines={1} style={{ color: t.textSub, fontSize: 17, lineHeight: 23 }}>
                    {to.to === 'answer' ? tr('clone.answerHint') : tr('contactChat.placeholder', { name })}
                  </Text>
                </View>
              )}
              <TextInput
                ref={input}
                value={draft}
                onChangeText={keys.typed}
                multiline
                // the return key sends: grows over several lines as it wraps, but return never adds a new line
                returnKeyType="send"
                enablesReturnKeyAutomatically
                submitBehavior="submit"
                onSubmitEditing={send}
                maxLength={MAX_LEN}
                // typing again puts the keyboard back in place of the panel
                onFocus={closePanel}
                accessibilityLabel={tr('contactChat.placeholder', { name })}
                style={[styles.input, { color: t.text }]}
              />
              {/* microphone inside the box on the right: the same as the task composer, only when the server has voice set up */}
              {voice.on ? <ComposerIcon name="mic" else="plus" say={tr('voice.micLabel')} onPress={() => (closePanel(), Keyboard.dismiss(), voice.dict.start())} /> : null}
            </View>
            {/* hand off stays outside: hidden in '+' people could not find it; an icon, not a word, readable in every language. Not for people from the web or who cannot receive */}
            {c.web || c.webOnly || c.reach === 'unreachable' || !canEntrust() ? null : (
              <Pressable accessibilityRole="button" accessibilityLabel={tr('contactChat.entrust')} onPress={() => (closePanel(), Keyboard.dismiss(), entrust(navigation, id))} hitSlop={4} style={({ pressed }) => [styles.side, { opacity: pressed ? 0.5 : 1 }]}>
                <EntrustIcon size={23} />
              </Pressable>
            )}
            {/* no send button: '+' always stays here; the keyboard's return key sends */}
            <Pressable accessibilityRole="button" accessibilityLabel={tr('contactChat.plus')} accessibilityState={{ expanded: panel === 'plus' }} onPress={() => togglePanel('plus')} hitSlop={4} style={({ pressed }) => [styles.side, { opacity: pressed ? 0.5 : 1 }]}>
              <Sym name={panel === 'plus' ? 'xmark.circle' : 'plus.circle'} else="plus" size={27} weight="regular" color={t.textBody} />
            </Pressable>
          </View>
          </>
        )}
      </View>
      {/* where the keyboard was: '+' shows tiles, the round button shows the three tiers */}
      {panel && !c.web?.gone ? (
        <View style={[styles.panel, { minHeight: panelH + insets.bottom, paddingBottom: insets.bottom + 12, borderTopColor: t.separator }]}>
          {panel === 'tier' ? (
            <View style={{ gap: 10 }}>
              <Text style={[styles.panelTitle, { color: t.textSub }]}>{noOrphan(look === 'online' ? tr('contactProfile.tierRow', { name }) : tr('clone.tierOff', { name }))}</Text>
              <TierChoices c={c} onPicked={closePanel} />
            </View>
          ) : (
            <PlusPanel webOnly={!!c.webOnly} canHand={!c.web && !c.webOnly && c.reach !== 'unreachable' && canEntrust()} onCamera={() => pickMedia(true)} onLibrary={() => pickMedia(false)} onFile={pickFile} onEntrust={() => (closePanel(), entrust(navigation, id))} />
          )}
        </View>
      ) : null}

      {/* top bar last, stacked on top */}
      <View style={[styles.top, { paddingTop: insets.top, height: topH, backgroundColor: t.grouped }]}>
        {inPane ? <View style={{ width: 44 }} /> : <Drop height={44} say={tr('common.back')} onPress={() => navigation.goBack()} style={{ width: 44 }} icon={<Sym name="chevron.left" else="back" size={18} color={t.text} />} />}
        <View style={styles.whoCol}>
          <Pressable accessibilityRole="button" accessibilityLabel={tr('contactChat.avatar', { name })} onPress={toProfile} style={({ pressed }) => [styles.who, { opacity: pressed ? 0.5 : 1 }]}>
            <Text numberOfLines={1} style={{ color: t.text, fontSize: 17, lineHeight: 22, fontWeight: '600', maxWidth: '100%' }}>{name}</Text>
          </Pressable>
        </View>
        <Drop height={44} say={tr('chatInfo.title')} onPress={() => (closePanel(), Keyboard.dismiss(), navigation.navigate('ChatInfo', { id }))} style={{ width: 44 }} icon={<Sym name="ellipsis" else="more" size={18} color={t.text} />} />
      </View>
      <Toast text={toast} top={topH + 4} />

      {voice.sheets}
      <ReportOne
        m={reportOf}
        name={name}
        accountId={id}
        onDismiss={() => setReportOf(null)}
        onSent={(alsoBlock) => {
          setReportOf(null);
          say(tr('contactProfile.reportSent'));
          if (alsoBlock) people.block(id);
        }}
      />
      <Sheet visible={!!noteOf} onDismiss={() => setNoteOf(null)}>
        {noteOf ? (
          <Group>
            <Row title={tr('ask.undoSaid')} subtitle={tr('ask.undoSaidNote', { name })} chevron={false} onPress={() => (setNoteOf(null), haptic('done'), noteOf.ask_id && noteOf.event_id ? void askBook()?.undoRevise(noteOf.ask_id, noteOf.event_id) : undefined)} />
            <Row title={tr('ask.seeVer')} onPress={() => (setNoteOf(null), setTimeout(() => navigation.navigate('AskFull', { id: noteOf.ask_id, v: noteOf.version }), 250))} last />
          </Group>
        ) : null}
      </Sheet>
      {/* Android has no system long-press menu: a sheet with the same items slides up from the bottom */}
      <Sheet visible={!!menuOf} onDismiss={() => setMenuOf(null)}>
        {menuOf ? (
          <Group>
            {menuOf.items.map((x, i) => (
              <Row key={x.id} title={x.title} chevron={false} last={i === menuOf.items.length - 1} onPress={() => onMenu(menuOf.m, x.id)} />
            ))}
          </Group>
        ) : null}
      </Sheet>
    </View>
  );
}

// ---------------------------------------------------------------- // ---------------------------------------------------------------- top box
function AskBox({ rows, onOpen }: { rows: AskBoxRow[]; onOpen: (a: AskBoxRow) => void }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const [open, setOpen] = useState(false);
  if (!rows.length) return null;
  const { shown, more, waiting } = boxRows(rows, open);
  const body = (
    // white card, no outline, no orange fill (outline and orange fill looked odd); an orange dot before the rows waiting for me, orange text on the third line, and on the right the orange glass button from the home page
    <View style={[styles.askBox, { backgroundColor: t.card }]}>
      {shown.map((a, i) => (
        <Fresh key={a.ask_id} id={a.ask_id}>
        <Pressable accessibilityRole="button" accessibilityLabel={[a.line1, a.title, a.line3, a.button].filter(Boolean).join('，')} onPress={() => onOpen(a)} style={({ pressed }) => [styles.askRow, i > 0 ? { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: t.separator } : null, { opacity: pressed ? 0.6 : 1 }]}>
          {/* the progress ring only on the white rows (in progress); the rows waiting for me have a button on the right, and one more ring would squeeze out the deadline */}
          {a.progress && !a.urgent ? (
            <ProgressRing done={a.progress.done} total={a.progress.total} />
          ) : null}
          <View style={{ flex: 1, gap: 1 }}>
            <Text numberOfLines={1} style={{ color: t.textSub, fontSize: 13, lineHeight: 17 }}>{a.line1}</Text>
            <Text numberOfLines={1} style={{ color: t.text, fontSize: 16, lineHeight: 21, fontWeight: '600' }}>{a.title}</Text>
            {a.line3 ? (
              <View style={styles.askLine3}>
                {a.urgent ? <View style={[styles.askDot, { backgroundColor: t.accentText }]} /> : null}
                {a.done ? <Sym name="checkmark.circle.fill" else="checkTiny" size={15} color={t.green} /> : null}
                <Text numberOfLines={1} style={{ flexShrink: 1, color: a.urgent ? t.accentText : a.done ? t.greenText : t.textBody, fontSize: 14, lineHeight: 19, fontWeight: a.urgent || a.done ? '600' : '400' }}>{a.line3}</Text>
              </View>
            ) : null}
          </View>
          {a.spinning ? <Spinner small /> : a.urgent && a.button ? (
            <RowButton label={a.button} onPress={() => onOpen(a)} />
          ) : (
            <Sym name="chevron.right" else="chevronRight" size={14} color={t.chevron} />
          )}
        </Pressable>
        </Fresh>
      ))}
      {more || (open && rows.length > BOX_MAX) ? (
        <Pressable accessibilityRole="button" accessibilityState={{ expanded: open }} onPress={() => (animateNextLayout(), setOpen(!open))} style={[styles.askMore, { borderTopColor: t.separator }]}>
          <Text style={{ color: t.accentText, fontSize: 15 }}>{more ? (waiting ? tr('contactChat.moreAsksWait', { n: more, w: waiting }) : tr('contactChat.moreAsks', { n: more })) : tr('today.less')}</Text>
        </Pressable>
      ) : null}
    </View>
  );
  // once expanded it follows the box's own height, and when there is too much this block scrolls as a whole page (no separate scroll bar inside the small box)
  return open ? <ScrollView style={{ maxHeight: '75%', flexGrow: 0, flexShrink: 0 }} contentContainerStyle={styles.askWrap}>{body}</ScrollView> : <View style={styles.askWrap}>{body}</View>;
}

/** The thing just sent: when returning to this page, that row slides in from the top, lights up on a light orange fill, then fades (other rows unchanged) */
function Fresh({ id, children }: { id: string; children: React.ReactNode }) {
  const t = useTheme();
  const focused = useIsFocused();
  const reduce = useReduceMotion();
  const isNew = () => justSent.id === id && Date.now() - justSent.at < 10000;
  const show = useRef(new Animated.Value(isNew() ? 0 : 1)).current;
  const glow = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    // when sent, this page is pressed under the hand-off page: wait until it is back and visible before moving
    if (!focused) return;
    if (!isNew()) return show.setValue(1);
    justSent.id = '';
    Animated.sequence([
      Animated.delay(reduce ? 0 : 250),
      Animated.timing(show, { toValue: 1, duration: reduce ? 0 : 340, easing: Easing.out(Easing.cubic), useNativeDriver: true }),
      Animated.timing(glow, { toValue: 1, duration: 200, useNativeDriver: true }),
      Animated.timing(glow, { toValue: 0, duration: 900, delay: 400, useNativeDriver: true }),
    ]).start();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focused, id]);
  return (
    <Animated.View style={{ opacity: show, transform: [{ translateY: show.interpolate({ inputRange: [0, 1], outputRange: [-18, 0] }) }] }}>
      <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, { backgroundColor: warmBg(t), opacity: glow }]} />
      {children}
    </Animated.View>
  );
}

// ---------------------------------------------------------------- // ---------------------------------------------------------------- bubble
function Tail({ side, color }: { side: 'left' | 'right'; color: string }) {
  return <View style={[styles.tail, side === 'left' ? { left: -6, borderRightWidth: 7, borderRightColor: color } : { right: -6, borderLeftWidth: 7, borderLeftColor: color }]} />;
}

function Bubble({ stuck, row, name, avatar, items, onMenuPick, onLongPress, onSource, onOpenFailed, note, onNote, card, cardView, hideFiles, quiet, onQuiet }: { /** The other side cannot receive right now: undelivered messages are not offered for resend */ stuck: boolean; /** The view is shown in the card, so the bubble does not repeat it */ hideFiles?: boolean; /** Card carried by the clone: shown under the text */ card?: ShownCard | null; cardView?: React.ReactNode; /** I no longer receive this kind of notice from them */ quiet?: boolean; onQuiet?: () => void; note: SaidNote | null; onNote: (x: SaidNote) => void; row: Extract<ChatRow, { kind: 'bubble' }>; name: string; avatar: React.ReactNode; items: MenuItem[]; onMenuPick: (k: string) => void; onLongPress: () => void; onSource: (askId: string) => void; onOpenFailed: () => void }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const { m, side } = row;
  const left = side === 'left';
  const covered = !!row.cover;
  const said = besideCard(m.text, card ?? null);
  const bg = covered ? t.secondary : m.by === 'clone' ? t.bubbleClone : left ? t.card : t.bubbleMe;
  const files = hideFiles ? undefined : m.files;
  const onlyMedia = !covered && !m.text && !!files?.length;
  const content = covered ? (
    <Pressable accessibilityRole="button" disabled={row.cover !== 'masked'} onPress={() => (void chat.reveal(m.msg_id), revealWords(m.text ? [m.text] : []))} onLongPress={NativeMenu ? undefined : onLongPress}>
      <Text style={{ color: t.textSub, ...txt.body }}>{row.cover === 'masked' ? tr('contactChat.masked') : tr('contactChat.unknown', { name })}</Text>
    </Pressable>
  ) : (
    <View style={{ gap: 6 }}>
      {said ? (
        <Pressable accessibilityRole="text" disabled={!!NativeMenu} onLongPress={onLongPress}>
          {m.by === 'clone' ? <LinkText text={said} style={{ color: t.text, ...txt.body }} /> : <Text style={{ color: t.text, ...txt.body }}>{said}</Text>}
        </Pressable>
      ) : null}
      {files?.map((f) => (f.mime.startsWith('image/') ? <ChatImage key={f.blob_id} f={f} m={m} incoming={left} onLongPress={onLongPress} /> : <FileCard key={f.blob_id} f={f} onLongPress={onLongPress} onFailed={onOpenFailed} />))}
    </View>
  );
  return (
    <View>
    {/* who said it and which thing it is about: its own line on top, so the avatar lines up with the bubble top */}
    {row.who || row.source ? (
      <View style={[styles.above, left ? { alignItems: 'flex-start' } : { alignItems: 'flex-end' }]}>
        {row.who ? <Text style={[styles.small, { color: t.textSub }]}>{row.who}</Text> : null}
        {row.source ? (
          <Pressable accessibilityRole="link" accessibilityLabel={row.source.text} disabled={!row.source.askId} onPress={() => row.source?.askId && onSource(row.source.askId)} hitSlop={{ top: 14, bottom: 14, left: 8, right: 8 }}>
            <Text numberOfLines={1} style={[styles.small, { color: t.textSub }]}>{row.source.text}</Text>
          </Pressable>
        ) : null}
      </View>
    ) : null}
    <View style={[styles.line, left ? null : styles.lineRight, row.who || row.source ? { paddingTop: 0 } : null]}>
      {avatar}
      <View style={[styles.col, left ? { alignItems: 'flex-start' } : { alignItems: 'flex-end' }]}>
        {covered || said || files?.length || !cardView ? <View style={[styles.bubble, onlyMedia ? styles.bubbleMedia : null, { backgroundColor: onlyMedia ? 'transparent' : bg }]}>
          {/* long press opens the system menu: attached to the whole bubble (wrap); things to tap inside (image, file, the covered sentence) still take taps as usual */}
          {NativeMenu && items.length ? <NativeMenu wrap items={items} corner={18} backing={t.grouped} onMenuPick={(e) => { const k = e.nativeEvent.id; const feel = items.find((x) => x.id === k)?.feel; if (feel) haptic(feel); onMenuPick(k); }} style={StyleSheet.absoluteFill} /> : null}
          {onlyMedia ? null : <Tail side={side} color={bg} />}
          {content}
        </View> : null}
        {/* only a card, no text: long pressing the ring around the card can still report */}
        {covered ? null : cardView && !said && !files?.length ? <Pressable accessible={false} accessibilityRole="button" accessibilityLabel={tr('contactChat.report')} onLongPress={onLongPress} style={{ alignSelf: 'stretch' }}>{cardView}</Pressable> : cardView}
        {m.sources?.length && !covered ? <Text style={[styles.small, { color: t.textSub }]}>{tr('clone.from', { names: m.sources.join(' · ') })}</Text> : null}
        {m.broadcast && left && onQuiet ? (
          <Pressable accessibilityRole="button" disabled={quiet} onPress={() => (haptic('done'), onQuiet())} hitSlop={{ top: 8, bottom: 12, left: 8, right: 8 }}>
            <Text style={[styles.small, { color: quiet ? t.textSub : t.accentText }]}>{tr(quiet ? 'clone.quieted' : 'clone.quiet')}</Text>
          </Pressable>
        ) : null}
        {row.delivery === 'waiting' ? <Text style={[styles.small, { color: t.textSub }]}>{tr('contactChat.waiting')}</Text> : null}
        {row.delivery === 'failed' && stuck ? <Text style={[styles.small, { color: t.textSub }]}>{tr('contactChat.notDelivered')}</Text> : row.delivery === 'failed' ? (
          <Pressable accessibilityRole="button" onPress={() => void chat.resend(m.msg_id)} hitSlop={6}>
            <Text style={[styles.small, { color: t.redText }]}>{tr('contactChat.failed')}</Text>
          </Pressable>
        ) : null}
        {note && !row.delivery ? <SaidLine note={note} peer={m.peer} msgId={m.msg_id} onNote={onNote} right={!left} /> : null}
      </View>
    </View>
    </View>
  );
}

/** Whether my clone recorded this sentence into the brief. When unsure, 'yes' and 'no' follow */
function SaidLine({ note, peer, msgId, onNote, right }: { note: SaidNote; peer: string; msgId: string; onNote: (x: SaidNote) => void; right: boolean }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  if (note.act === 'ask') {
    // not dispatched to the computer: that question stays, say so
    const yes = (on: boolean) => (haptic('pick'), void askBook()?.answerSaid(msgId, on).then((ok) => ok || leaveToast(peer, tr('ask.pcAsleep'))));
    return (
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: right ? 'flex-end' : 'flex-start', gap: 8 }}>
        <Text style={[styles.small, { color: t.textSub }]}>{note.text}</Text>
        <PillButton compact label={tr('ask.yes')} onPress={() => yes(true)} />
        <PillButton compact label={tr('ask.no')} onPress={() => yes(false)} />
      </View>
    );
  }
  const go = note.act === 'retry' ? () => void (note.ask_id && askBook()?.retry(note.ask_id, msgId).then((ok) => ok || leaveToast(peer, tr('ask.pcAsleep')))) : note.act ? () => onNote(note) : undefined;
  return (
    <Pressable accessibilityRole={go ? 'button' : 'text'} disabled={!go} onPress={go} hitSlop={{ top: 8, bottom: 12, left: 8, right: 8 }}>
      <Text style={[styles.small, { color: t.textSub, textAlign: right ? 'right' : 'left' }]}>{note.text}</Text>
    </Pressable>
  );
}

/**
 * What I answered and tapped 'send': shown first as the clone's words, replaced when the real sentence arrives. Not yet handed to the computer: says 'sent when the computer wakes', can be changed or not sent;
 * computer received it but has not replied: says 'asking the computer whether it worked', no change of mind at this point (otherwise two different things would be sent).
 */
function TellingBubble({ x, avatar, onRedo, onDrop }: { x: Telling; avatar: React.ReactNode; onRedo: () => void; onDrop: () => void }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  return (
    <View>
    <View style={[styles.above, { alignItems: 'flex-end' }]}>
      <Text style={[styles.small, { color: t.textSub }]}>{tr('contactChat.yourClone')}</Text>
    </View>
    <View style={[styles.line, styles.lineRight, { paddingTop: 0 }]}>
      {avatar}
      <View style={[styles.col, { alignItems: 'flex-end' }]}>
        <View style={[styles.bubble, { backgroundColor: t.bubbleClone }]}>
          <Tail side="right" color={t.bubbleClone} />
          <Text style={{ color: t.text, ...txt.body }}>{x.text}</Text>
        </View>
        {x.state === 'busy' ? null : <Text style={[styles.small, { color: t.textSub }]}>{tr(x.state === 'wait' ? 'clone.waitPc' : 'clone.asking')}</Text>}
        {x.state === 'wait' ? (
          <View style={styles.tellActs}>
            {x.what === 'approve' ? <PillButton compact label={tr(x.build ? 'clone.dontBuild' : 'clone.dontSend')} onPress={onDrop} /> : null}
            {x.build ? null : <PillButton compact label={tr('clone.change')} onPress={onRedo} />}
          </View>
        ) : null}
      </View>
    </View>
    </View>
  );
}

/** The view of work half done or done: placed at the top of the card */
function Shot({ f }: { f: FileRef }) {
  const t = useTheme();
  const [path, setPath] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    void fileOf(f).then((p) => live && setPath(p));
    return () => {
      live = false;
    };
  }, [f]);
  return path ? <Image accessibilityIgnoresInvertColors source={{ uri: `file://${path}` }} style={styles.shot} resizeMode="cover" /> : <View style={[styles.shot, { backgroundColor: t.secondary }]} />;
}

function PendingBubble({ p, avatar, stuck }: { p: Pending; avatar: React.ReactNode; stuck: boolean }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const img = p.file.mime.startsWith('image/');
  return (
    <View style={[styles.line, styles.lineRight]}>
      {avatar}
      <View style={[styles.col, { alignItems: 'flex-end' }]}>
        <View style={{ opacity: p.state === 'uploading' ? 0.6 : 1 }}>
          {img ? <Image source={{ uri: p.file.uri }} style={[styles.thumb, { borderColor: t.separator }]} resizeMode="cover" /> : <FileFace name={p.file.name} size={p.file.size} />}
          {p.state === 'uploading' ? (
            <View style={styles.overlay}>
              <Spinner small />
            </View>
          ) : null}
        </View>
        {p.state === 'failed' && stuck ? <Text style={[styles.small, { color: t.textSub }]}>{tr('contactChat.notDelivered')}</Text> : p.state === 'failed' ? (
          <Pressable accessibilityRole="button" onPress={() => chat.retryUpload(p.id)} hitSlop={6}>
            <Text style={[styles.small, { color: t.redText }]}>{tr('contactChat.failed')}</Text>
          </Pressable>
        ) : null}
      </View>
    </View>
  );
}

function ChatImage({ f, m, incoming, onLongPress }: { f: FileRef; m: ChatMsg; incoming: boolean; onLongPress: () => void }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const insets = useSafeAreaInsets();
  const [path, setPath] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [sensitive, setSensitive] = useState(false);
  const [big, setBig] = useState(false);
  useEffect(() => {
    let live = true;
    void fileOf(f).then(async (p) => {
      if (!live) return;
      if (!p) return setFailed(true);
      // check only what others sent: the system's sensitive-content detection blurs nudity first (iPhone; shown as usual when it is off in Settings)
      if (incoming && !m.revealed && (await isSensitiveImage(p))) live && setSensitive(true);
      if (live) setPath(p);
    });
    return () => {
      live = false;
    };
  }, [f, incoming, m.revealed]);
  const blurred = sensitive && !m.revealed;
  if (failed) return <FileFace name={tr('contactChat.image')} size={f.size} />;
  if (!path) return <View style={[styles.thumb, styles.thumbWait, { backgroundColor: t.secondary }]}><Spinner small /></View>;
  const uri = `file://${path}`;
  return (
    <>
      <Pressable accessibilityRole="imagebutton" accessibilityLabel={blurred ? tr('contactChat.blurred') : tr('contactChat.image')} onLongPress={NativeMenu ? undefined : onLongPress} onPress={() => (blurred ? void chat.reveal(m.msg_id) : setBig(true))}>
        <Image source={{ uri }} blurRadius={blurred ? 40 : 0} style={[styles.thumb, { borderColor: t.separator }]} resizeMode="cover" />
        {blurred ? (
          <View style={styles.overlay}>
            <Text style={styles.blurText}>{tr('contactChat.blurred')}</Text>
          </View>
        ) : null}
      </Pressable>
      <Modal visible={big} transparent animationType="fade" onRequestClose={() => setBig(false)}>
        <View style={styles.full}>
          <ScrollView maximumZoomScale={4} centerContent contentContainerStyle={{ flexGrow: 1, justifyContent: 'center' }}>
            <Pressable accessibilityRole="button" accessibilityLabel={tr('detail.pictureClose')} onPress={() => setBig(false)}>
              <Image source={{ uri }} style={{ width: '100%', aspectRatio: 1 }} resizeMode="contain" />
            </Pressable>
          </ScrollView>
          <Drop height={44} say={tr('detail.pictureClose')} onPress={() => setBig(false)} style={{ position: 'absolute', top: insets.top + 5, right: 16, width: 44 }} icon={<Sym name="xmark" else="closeSmall" size={16} color={t.text} />} />
        </View>
      </Modal>
    </>
  );
}

function FileFace({ name, size }: { name: string; size: number }) {
  const t = useTheme();
  return (
    <View style={[styles.file, { backgroundColor: t.card }]}>
      <Sym name="doc" else="file" size={22} weight="regular" color={t.textBody} />
      <View style={{ flexShrink: 1 }}>
        <Text numberOfLines={2} style={{ color: t.text, fontSize: 16, lineHeight: 21 }}>{name}</Text>
        <Text style={{ color: t.textSub, fontSize: 13, lineHeight: 17 }}>{fileSize(size)}</Text>
      </View>
    </View>
  );
}

function FileCard({ f, onLongPress, onFailed }: { f: FileRef; onLongPress: () => void; onFailed: () => void }) {
  const [busy, setBusy] = useState(false);
  const open = async () => {
    setBusy(true);
    const p = await fileOf(f);
    setBusy(false);
    if (!p || !(await previewFile(p, f.mime, f.name))) onFailed();
  };
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={`${f.name}，${fileSize(f.size)}`} onPress={open} onLongPress={NativeMenu ? undefined : onLongPress} style={{ maxWidth: '100%', opacity: busy ? 0.6 : 1 }}>
      <FileFace name={f.name} size={f.size} />
    </Pressable>
  );
}

/** The small image in the quote block when reporting an image: if it cannot be fetched, write '[image]' */
function QuoteImage({ f }: { f: FileRef }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const [path, setPath] = useState<string | null | undefined>(undefined);
  useEffect(() => {
    let live = true;
    void fileOf(f).then((p) => live && setPath(p));
    return () => {
      live = false;
    };
  }, [f]);
  if (path === null) return <Text style={{ color: t.text, ...txt.body }}>{tr('contactChat.image')}</Text>;
  if (!path) return <View style={[styles.quoteImg, { backgroundColor: t.card }]} />;
  return <Image accessibilityLabel={tr('contactChat.image')} source={{ uri: `file://${path}` }} style={[styles.quoteImg, { borderColor: t.separator }]} resizeMode="cover" />;
}

// ---------------------------------------------------------------- 「＋」
/** '+': tiles where the keyboard was — photo, camera, file, hand off a thing (when he can take one). A person from the web: text only, one line why */
function PlusPanel({ webOnly, canHand, onCamera, onLibrary, onFile, onEntrust }: { webOnly: boolean; canHand: boolean; onCamera: () => void; onLibrary: () => void; onFile: () => void; onEntrust: () => void }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  if (webOnly) return <Text style={[styles.panelTitle, { color: t.textSub }]}>{noOrphan(tr('clone.webTextOnly'))}</Text>;
  const tiles: { key: string; label: string; icon: React.ReactNode; onPress: () => void }[] = [
    { key: 'library', label: tr('chatInfo.tilePhoto'), icon: <Sym name="photo.on.rectangle" else="photo" size={26} weight="regular" color={t.textBody} />, onPress: onLibrary },
    { key: 'camera', label: tr('chatInfo.tileCamera'), icon: <Sym name="camera" else="camera" size={26} weight="regular" color={t.textBody} />, onPress: onCamera },
    { key: 'file', label: tr('chatInfo.tileFile'), icon: <Sym name="doc" else="file" size={26} weight="regular" color={t.textBody} />, onPress: onFile },
    ...(canHand ? [{ key: 'entrust', label: tr('contactChat.entrust'), icon: <EntrustIcon size={28} />, onPress: onEntrust }] : []),
  ];
  return (
    <View style={styles.tiles}>
      {tiles.map((x) => (
        <Pressable key={x.key} accessibilityRole="button" accessibilityLabel={x.label} onPress={x.onPress} style={({ pressed }) => [styles.tile, { opacity: pressed ? 0.5 : 1 }]}>
          <View style={[styles.tileFace, { backgroundColor: t.card }]}>{x.icon}</View>
          <Text numberOfLines={2} style={[styles.tileLabel, { color: t.textSub }]}>{x.label}</Text>
        </Pressable>
      ))}
    </View>
  );
}

/**
 * The line above the composer: who answers him now, in words. The clone receiving: green dot + "your clone is receiving";
 * me: "you reply yourself"; clone offline: "your clone is offline". No name: a name can be any length. Tapping the line opens the three tiers where the keyboard was.
 */
function WhoLine({ c, look, open, onPress }: { c: ContactView; look: CloneLook; open: boolean; onPress: () => void }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const line = tierLine(c, look);
  if (!line) return null;
  const tier = tierNow(c, look);
  const on = !line.off && tier !== 'me';
  const words = line.off ? tr('contactChat.whoOff') : tr(tier === 'receive_work' ? 'contactChat.whoWork' : tier === 'receive' ? 'contactChat.whoClone' : 'contactChat.whoMe');
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={`${words}，${tr('contactChat.whoChange')}`} accessibilityState={{ expanded: open }} onPress={onPress} hitSlop={6} style={({ pressed }) => [styles.whoLine, { opacity: pressed ? 0.5 : 1 }]}>
      {on ? <View style={[styles.whoDot, { backgroundColor: t.greenText }]} /> : null}
      <Text numberOfLines={1} style={[styles.whoText, { color: t.textSub, flexShrink: 1 }]}>{words}</Text>
      <Text style={[styles.whoText, { color: t.textSub }]}> · </Text>
      <Text style={[styles.whoText, { color: t.accentText, fontWeight: '600' }]}>{tr('contactChat.whoChange')}</Text>
    </Pressable>
  );
}

// ---------------------------------------------------------------- // ---------------------------------------------------------------- report one message (2.6.1)
export function ReportOne({ m, name, accountId, onDismiss, onSent }: { m: ChatMsg | null; name: string; /** Which conversation (for a web user it is web:..., replaced by their account when written into a report) */ accountId: string; onDismiss: () => void; onSent: (alsoBlock: boolean) => void }) {
  const t = useRaised(); // sheet background: in dark mode a white card, the input is one step lighter than the sheet, otherwise the edge is invisible
  const { t: tr } = useTranslation();
  const [reason, setReason] = useState<ReportReason | null>(null);
  const [note, setNote] = useState('');
  const [alsoBlock, setAlsoBlock] = useState(false);
  // send the latest few together: not ticked by default, and say clearly that ticking lets us see them
  const [recent, setRecent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const last = useRef<ChatMsg | null>(null);
  if (m) last.current = m;
  const msg = m ?? last.current;
  useEffect(() => {
    if (!m) {
      setReason(null);
      setNote('');
      setAlsoBlock(false);
      setRecent(false);
      setErr(null);
    }
  }, [m]);
  const clone = msg?.by === 'clone';
  const ready = !!reason && (reason !== 'other' || !!note.trim()) && !busy;
  const send = async () => {
    if (!reason || !msg) return;
    setBusy(true);
    setErr(null);
    const text = msg.text ?? msg.files?.map((f) => (f.mime.startsWith('image/') ? tr('contactChat.image') : tr('contactChat.file', { name: f.name }))).join(' ') ?? '';
    const one = { msg_id: msg.msg_id, text, sent_at: msg.sent_at ?? new Date(msg.server_ms ?? msg.created_ms).toISOString() };
    const attach = recent ? withRecent(one, await Promise.resolve(recentTalkWith(accountId)).catch(() => [])) : [one];
    const r = await people.report(reportBody(accountId, peopleSnapshot().data.contacts.find((x) => x.account_id === accountId), { reason, note, ask_id: msg.context?.ask_id, attach }));
    setBusy(false);
    if (r === 'ok') return onSent(alsoBlock);
    setErr(tr(r === 'net' ? 'contactChat.reportNet' : 'contactChat.reportFailed'));
  };
  const about = tr('contactProfile.reportBody', { name });
  // no space after the Chinese or Japanese full stop, one space for other languages
  const body = clone ? `${about}${about.endsWith('。') ? '' : ' '}${tr('contactChat.reportCloneNote', { name })}` : about;
  return (
    <Sheet visible={!!m} onDismiss={onDismiss} title={tr(clone ? 'contactChat.reportTitleClone' : 'contactChat.reportTitle')} body={body}>
      <View style={{ gap: 12 }}>
        {msg ? (
          <View style={[styles.quote, { backgroundColor: t.secondary }]}>
            {/* the one reported is an image: show that small image */}
            {!msg.text && msg.files?.[0]?.mime.startsWith('image/') ? <QuoteImage f={msg.files[0]} /> : null}
            {!msg.text && msg.files?.[0]?.mime.startsWith('image/') ? null : <Text numberOfLines={6} style={{ color: t.text, ...txt.body }}>{msg.text ?? (msg.files?.[0] ? (msg.files[0].mime.startsWith('image/') ? tr('contactChat.image') : tr('contactChat.file', { name: msg.files[0].name })) : '')}</Text>}
          </View>
        ) : null}
        {recent ? null : <Text style={{ color: t.textSub, fontSize: 14, lineHeight: 19, paddingHorizontal: 8 }}>{tr('contactChat.reportAttachNote')}</Text>}
        <Group>
          {REASONS.map(([k, key], i) => (
            <Row key={k} title={tr(key)} onPress={() => (haptic('pick'), setReason(k))} chevron={false} last={i === REASONS.length - 1} leading={<Radio on={reason === k} />} />
          ))}
        </Group>
        {reason === 'other' ? <TextInput value={note} onChangeText={setNote} multiline autoFocus accessibilityLabel={tr('contactProfile.reasonOther')} style={[styles.otherInput, { backgroundColor: t.card, color: t.text }]} /> : null}
        <Check on={recent} onPress={() => setRecent(!recent)} label={tr('contactChat.reportRecent')} note={tr('contactChat.reportRecentNote')} />
        <Check on={alsoBlock} onPress={() => setAlsoBlock(!alsoBlock)} label={tr('contactProfile.alsoBlock', { name })} />
        {err ? <Text accessibilityLiveRegion="polite" style={{ color: t.redText, fontSize: 15, textAlign: 'center' }}>{err}</Text> : null}
        <PillButton kind="primary" feel="done" label={tr('contactProfile.reportSend')} disabled={!ready} status={busy ? 'busy' : undefined} onPress={send} />
      </View>
    </Sheet>
  );
}

const styles = StyleSheet.create({
  top: { position: 'absolute', top: 0, left: 0, right: 0, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 12, gap: 8 },
  who: { alignSelf: 'stretch', flexGrow: 1, alignItems: 'center', justifyContent: 'center', gap: 3, minHeight: 44, paddingVertical: 4 },
  whoCol: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  tellActs: { flexDirection: 'row', gap: 8, marginTop: 2 },
  shot: { width: '100%', aspectRatio: 1.5, borderRadius: 12, borderCurve: 'continuous' },
  center: { textAlign: 'center', fontSize: 13, lineHeight: 18, paddingVertical: 8 },
  note: { paddingHorizontal: 24 },
  empty: { paddingTop: 40, fontSize: 15, lineHeight: 21 },
  line: { flexDirection: 'row', alignItems: 'flex-start', gap: 8, paddingVertical: 4 },
  // avatar 36 plus gap 8: the text lines up with the bubble edge
  above: { paddingHorizontal: AV + 8 + 4, paddingTop: 6, paddingBottom: 3 },
  lineRight: { flexDirection: 'row-reverse' },
  col: { flexShrink: 1, maxWidth: '78%', gap: 3 },
  small: { fontSize: 13, lineHeight: 17, paddingHorizontal: 4 },
  bubble: { borderRadius: 18, borderCurve: 'continuous', paddingHorizontal: 14, paddingVertical: 9, minHeight: AV },
  bubbleMedia: { paddingHorizontal: 0, paddingVertical: 0 },
  // small tail: towards the avatar, about level with the avatar's centre line
  tail: { position: 'absolute', top: 12, width: 0, height: 0, borderTopWidth: 6, borderBottomWidth: 6, borderTopColor: 'transparent', borderBottomColor: 'transparent' },
  thumb: { width: 200, height: 200, borderRadius: 16, borderCurve: 'continuous', borderWidth: StyleSheet.hairlineWidth },
  thumbWait: { alignItems: 'center', justifyContent: 'center' },
  overlay: { ...StyleSheet.absoluteFillObject, alignItems: 'center', justifyContent: 'center', padding: 14 },
  blurText: { color: '#FFFFFF', fontSize: 14, lineHeight: 19, textAlign: 'center', fontWeight: '600' },
  file: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 14, paddingVertical: 11, borderRadius: 16, borderCurve: 'continuous', minWidth: 180 },
  full: { flex: 1, backgroundColor: 'rgba(0,0,0,0.94)' },
  // one row: round buttons and the box sit on the bottom line, the box grows upward as more is written
  // sizes on a 393-wide iPhone: box 40 tall with corners of 8, 8 above the home indicator area,
  // the last icon 10.5 from the right edge, the box right edge 92 from it; ours: box left 10, the '+' centre 24 from the right edge
  bar: { flexDirection: 'row', alignItems: 'flex-end', gap: 4, marginLeft: 2, marginRight: -4 },
  box: { flex: 1, flexDirection: 'row', alignItems: 'flex-end', minHeight: 40, borderRadius: 8, paddingLeft: 4 },
  // one line tall normally (40), grows as more is written, scrolls inside the box at about 7 lines
  input: { flex: 1, minHeight: 40, maxHeight: 188, paddingHorizontal: 10, paddingTop: 8, paddingBottom: 9, fontSize: 17, lineHeight: 23, textAlignVertical: 'top' },
  // aligned with the input text: box left 4 + text left 10, text top 8 (+1 for the system inset)
  hint: { position: 'absolute', left: 14, right: 44, top: 9 },
  side: { width: 40, height: 40, alignItems: 'center', justifyContent: 'center' },
  dictate: { borderRadius: 8, marginLeft: 2, marginRight: -4, paddingHorizontal: 8, paddingVertical: 4 },
  whoLine: { flexDirection: 'row', alignItems: 'center', alignSelf: 'flex-start', paddingHorizontal: 10, paddingBottom: 6, gap: 0 },
  whoDot: { width: 7, height: 7, borderRadius: 4, marginRight: 6 },
  whoText: { fontSize: 14, lineHeight: 19 },
  // the panel where the keyboard was
  panel: { borderTopWidth: StyleSheet.hairlineWidth, paddingTop: 16, paddingHorizontal: 16 },
  panelTitle: { fontSize: 15, lineHeight: 20, paddingHorizontal: 4 },
  tiles: { flexDirection: 'row', flexWrap: 'wrap', rowGap: 14 },
  tile: { width: '25%', alignItems: 'center', gap: 6 },
  tileFace: { width: 60, height: 60, borderRadius: 16, borderCurve: 'continuous', alignItems: 'center', justifyContent: 'center' },
  tileLabel: { fontSize: 13, lineHeight: 17, textAlign: 'center' },
  askWrap: { paddingHorizontal: 12, paddingBottom: 6 },
  askBox: { borderRadius: 18, borderCurve: 'continuous', overflow: 'hidden' },
  askLine3: { flexDirection: 'row', alignItems: 'center', gap: 7, marginTop: 1 },
  askDot: { width: 8, height: 8, borderRadius: 4 },
  askRow: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 14, paddingVertical: 10 },
  askMore: { alignItems: 'center', justifyContent: 'center', minHeight: 44, borderTopWidth: StyleSheet.hairlineWidth },
  // two-digit values like '12/14' must fit on one line at font size 13
  quote: { borderRadius: 14, borderCurve: 'continuous', padding: 12 },
  quoteImg: { width: 88, height: 88, borderRadius: 10, borderCurve: 'continuous', borderWidth: StyleSheet.hairlineWidth },
  otherInput: { minHeight: 88, borderRadius: 18, borderCurve: 'continuous', paddingHorizontal: 16, paddingTop: 12, paddingBottom: 12, fontSize: 17, textAlignVertical: 'top' },
});
