// The page for one item entrusted to me (incoming and deliver specs): the item arrived, discuss the request, accept, in progress, after delivery, check and fix then redeliver,
// cancelled, stopped, ignored and brought back, the other side's clone asks and my clone cannot answer. What to show is all decided by incomingView.ts; this file only draws and wires the buttons.
// Two uses: the routes askIncoming / askDelivered ({ id }) open it as a full page; or the item page uses setAskSlots({ Taker }) to embed
// IncomingTaker (SlotProps = { r, navigation }; to be swapped in incomingWire.ts once merged into the item page).
import { AskFiles } from './AskFiles';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { useTheme } from '../../theme/ThemeProvider';
import { Page } from '../../ui/page';
import { logRows } from '../../people/ask/view.ts';
import { GotCard, Story, TakerPage } from './incomingChat';
import { PillButton, useConfirm } from '../../ui/kit';
import { Sym } from '../../ui/native';
import { Drop } from '../../ui/gel';
import { MenuButton, type MenuEntry } from '../../ui/menu';
import { askBook, leaveToast, useAsk, useAsks, useCovered, useViewOpts } from '../../people/ask/app.ts';
import type { AskRec } from '../../people/ask/book.ts';
import { nameOf } from '../../people/model.ts';
import { isWeb } from '../../people/repo.ts';
import { people, usePeople } from '../../people/store.ts';
import type { TakeMode } from '../../people/contactMeta.ts';
import { tierNow } from '../../people/clone.ts';
import { useCloneLook } from '../../people/cloneApp.ts';
import { openAsk } from '../../people/askBox.ts';
import { isFinal } from '../../people/ask/fold.ts';
import { meaningOf } from '../../people/ask/gloss.ts';
import { wordsIn } from '../../people/ask/take.ts';
import { qid } from '../../sync/multi.ts';
import { sync, useSyncPick } from '../../sync/store.ts';
import type { Checklist } from '../../sync/ledger.ts';
import { ChecklistCard } from '../task/TaskDetailScreen';
import { aiTalkCount, glanceLine, incomingView, projectOf, type Btn, type InCtx, type ItemView, type Tier } from './incomingView.ts';
import { accountPcs, heardAt, pcNamesOf, pcStateOf, projectsOf, usePcRev } from './incomingPc.ts';
import { Asked, Banner, Buttons, Decide, Glance, Gray, ItemList, Links, PickCard, pickKey, Places, ProjectLine, Sending, StateBlock, TakeModeLine, TroubleLine, Words } from './incomingParts';
import { EndSheet, HandSheet, ItemSheet, TellSheet } from './incomingSheets';
import { Pictures, Thumb } from './ReviewSheets';
import { useReport } from './report';
import { Covered, useAskToast, useCover } from './parts';
import { shortProject } from '../../ui/fmt.ts';
import { startNotes, toChat } from './nav.ts';
import { useAskLogCount } from '../../people/askLogApp.ts';
import { winCount } from './askWindowView.ts';

const K = (k: string) => `ask.in.${k}`;
const str = (x: unknown) => (typeof x === 'string' ? x : '');
type Nav = { /** Inside the iPad home right pane */ pane?: boolean; navigate: (name: string, params?: object) => void; goBack: () => void; canGoBack?: () => boolean; isFocused?: () => boolean; getState?: () => { routeNames?: string[] } | undefined; addListener?: (e: 'blur', f: () => void) => () => void };

/** The item's context on my side: name, tier, computer */
export function useInCtx(r: AskRec | undefined): InCtx | null {
  const { t: tr } = useTranslation();
  const contact = usePeople((s) => (r ? s.data.contacts.find((c) => c.account_id === r.peer) : undefined));
  const look = useCloneLook();
  const sv = useSyncPick((s) => ({ configured: s.configured, computers: s.computers, ledger: s.ledger }));
  // The computer list and the time they last spoke were read back: redraw along (review follow-up item 5)
  const pcRev = usePcRev();
  // While a tap of mine is pending, look every 30 seconds (with no reply after 2 minutes, put the button back)
  const [tick, setTick] = useState(0);
  const waiting = !!r?.self.tap && r.self.tap.what !== 'sent';
  useEffect(() => {
    if (!waiting) return;
    const h = setInterval(() => setTick((x) => x + 1), 30_000);
    return () => clearInterval(h);
  }, [waiting]);
  const now = waiting ? Math.floor(Date.now() / 10_000) * 10_000 : Math.floor(Date.now() / 60_000) * 60_000;
  return useMemo(() => {
    if (!r) return null;
    const acct = accountPcs();
    return { r, name: contact ? nameOf(contact) : tr(K('someone')), tier: tierNow(contact, look) as Tier, pc: pcStateOf(sv, r, acct), now, projects: projectsOf(sv), pcNames: pcNamesOf(sv, acct), heardAt: heardAt(r.peer) };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [r, contact, look, sv, now, tr, pcRev, tick]);
}

/** Tapped "Can't do it, stop" on the answer page: the item page opens that sheet once it is shown */
let giveupNext: string | null = null;
export const giveupOnOpen = (id: string) => void (giveupNext = id);

/** Route askIncoming / askDelivered: { id } */
export function IncomingScreen({ route, navigation }: { route: { params?: { id?: string } }; navigation: Nav }) {
  const r = useAsk(route.params?.id);
  const { t: tr } = useTranslation();
  if (!r || r.mine)
    return (
      <Page title="">
        <Gray text={tr(K('openFailed'))} />
      </Page>
    );
  return <IncomingTaker r={r} navigation={navigation} />;
}

/** The full page: the item page uses setAskSlots({ Taker }) to embed it, and it is also the page of the route askIncoming.
 * Objectionable words the other side wrote in this item: wrapped outside in Covered, covered when hit inside, tap to look again */
export function IncomingTaker({ r, navigation }: { r: AskRec; navigation: Nav }) {
  return (
    <Covered.Provider value={useCovered(r)}>
      <Taker r={r} navigation={navigation} />
    </Covered.Provider>
  );
}

function Taker({ r, navigation }: { r: AskRec; navigation: Nav }) {
  useAsks();
  const t = useTheme();
  const { t: tr } = useTranslation();
  const c = useInCtx(r)!;
  const v = useMemo(() => incomingView(c, tr), [c, tr]);
  const id = r.ask_id;
  const f = r.f;
  const name = c.name;
  const web = isWeb(r.peer);
  const book = askBook();
  const cover = useCover();
  const take = r.self.take;
  const tap = r.self.tap;
  // The copy sent to them from the window that got opened (incoming spec 2.1)
  const winN = useAskLogCount(id);

  const [toast, say] = useAskToast(id);
  const confirm = useConfirm();
  // The large image opened from the list
  const [big, setBig] = useState<ItemView | null>(null);
  // The line I typed that was not sent (the item changed during decline / stop; a "Needs changes" noted while the computer was asleep, and the item changed when it woke)
  const [kept, setKept] = useState<Record<string, string | undefined>>({});
  const [sheet, setSheetRaw] = useState<null | 'decline' | 'giveup' | 'tell' | 'hand'>(null);
  // When "Decline" or "Stop" is opened, record how the item looked then: if it changed before sending (a new version, or already ended), say so and do not send
  const openedAt = useRef<{ version: number; state: string | null } | null>(null);
  const setSheet = (x: typeof sheet) => {
    if (x === 'decline' || x === 'giveup') openedAt.current = { version: f.version, state: f.state };
    setSheetRaw(x);
  };
  useEffect(() => {
    if (giveupNext !== id) return;
    giveupNext = null;
    if (v.menu.includes('giveup')) setSheet('giveup');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const changedSince = (): string | null => {
    const o = openedAt.current;
    const now = askBook()?.asks.get(id)?.f ?? f;
    if (isFinal(now.state)) return tr(K('endedAlready'));
    if (o && (now.version !== o.version || now.state !== o.state)) return tr(K('changedRecheck'), { name });
    return null;
  };
  // A second tap on the same button before it has gone out does not count ("Send to X" tapped repeatedly sends only once)
  const inFlight = useRef(new Set<string>());
  const once = async (key: string, fn: () => Promise<unknown> | unknown) => {
    if (inFlight.current.has(key)) return;
    inFlight.current.add(key);
    try {
      await fn();
    } finally {
      inFlight.current.delete(key);
    }
  };
  const [item, setItem] = useState<ItemView | null>(null);
  const [chosen, setChosen] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  // How to approve: remembered per person; when this person first assigns work, a choice appears above Accept, default "Auto"
  const keptMode = usePeople((s) => s.data.contacts.find((x) => x.account_id === r.peer)?.takeMode);
  const [modePick, setModePick] = useState<TakeMode | null>(null);
  const takeMode: TakeMode = modePick ?? keptMode ?? 'auto';
  const askMode = !web && !r.self.task_id && (v.rows.some((row) => row.some((b) => b.act === 'accept' || b.act === 'acceptDirect')) || !!v.pick);
  /** Before tapping Accept / Start in {project}: ones never recorded, or changed this time, are recorded first and told to the computer */
  const keepMode = async () => {
    if (!web && (modePick || !keptMode)) await people.setTakeMode(r.peer, takeMode);
  };

  // Leaving this page: the version the other side changed counts as seen (the light orange "changed the request" line no longer appears)
  useEffect(() => {
    const seen = () => void book?.sawVersion(id);
    const off = navigation.addListener?.('blur', seen);
    return () => {
      off?.();
      // iPad's right pane switching to something else has no "leave" event; closing it counts
      if (navigation.pane) seen();
    };
  }, [navigation, book, id]);

  const [reportNode, onTheirs] = useReport(r.peer, name, id, say);
  const lastOf = (types: string[]) => [...f.steps].reverse().find((x) => !x.skipped && types.includes(x.type));
  const briefStep = lastOf(['ask.brief', 'ask.revise']);
  const theirs = (text: string, step = briefStep) => (step && text ? () => onTheirs({ msg_id: step.event_id, text, at: step.at_ms }) : undefined);

  // Going back myself: if I already tapped back and left this page, do not pop one more page
  const backSoon = (ms = 350) => setTimeout(() => (navigation.isFocused?.() ?? true) && (navigation.canGoBack?.() ?? true) && navigation.goBack(), ms);
  const has = (route: string) => !!navigation.getState?.()?.routeNames?.includes(route);
  // Say a line under this item's page: use M3a's book.say (goes into the main thread of the two people, carrying this item)
  const sayInChat = async (text: string) => !!(await book?.say(id, text));
  const project = chosen ?? v.project?.name ?? null;
  /** Decline / stop sent: first look at whether the item changed meanwhile (a new version, or already ended); if so say so and do not send; after declining go back to the chat, stopping stays on this page */
  const end = (text: string | undefined) => {
    const k = sheet;
    const changed = changedSince();
    setSheet(null);
    // The item changed: do not send, say so; the text I typed is kept and still there next time it opens
    if (changed) {
      if (text && k) setKept((x) => ({ ...x, [k]: text }));
      return say(changed);
    }
    if (k) setKept((x) => ({ ...x, [k]: undefined }));
    void once('end', async () => {
      await (k === 'giveup' ? book?.giveup(id, text) : book?.decline(id, text));
      // The line carried by stopping cannot be seen on the web, so send it into the chat separately (the computer will tell them the line for one not accepted)
      if (web && k === 'giveup' && text) await book?.say(id, text);
    });
    if (k === 'decline') backSoon();
  };
  const takeIt = (x: Parameters<NonNullable<typeof book>['take']>[1]) => void book?.take(id, x);

  // "Needs changes" and changing the drafted message: the same kind of full page as "Change the request" (EditSayScreen)
  const sayPage = (what: 'more' | 'words') => navigation.navigate('AskEdit', { take: id, what, ...(what === 'words' ? { about: v.kind === 'ask_held' ? 'question' : 'discuss' } : {}) });

  // This item is finished (they accepted): if this page is open, go back to the chat, and the top row there says "Done"
  const finished = f.state === 'accepted' || f.state === 'accepted_partial';
  const wasFinished = useRef(finished);
  // While typing in the composer: do not go back to the chat on my own, so as not to drop an unsent message
  const typing = useRef('');
  useEffect(() => {
    if (wasFinished.current || !finished) return;
    wasFinished.current = true;
    const k = setTimeout(() => typing.current.trim() || toChat(navigation, r.peer), 1200);
    return () => clearTimeout(k);
  }, [finished, navigation, r.peer]);
  // The line added on the "Accept and start" page: send it once the computer has opened the task window, then delete it
  const taskPcNow = r.self.take_pc ?? r.self.pc;
  useEffect(() => {
    const note = startNotes[id];
    if (!note || !r.self.task_id || !taskPcNow) return;
    delete startNotes[id];
    sync.say(qid(taskPcNow, r.self.task_id), note);
  }, [id, r.self.task_id, taskPcNow]);
  const accepting = v.rows.some((row) => row.some((b) => b.act === 'accept' || b.act === 'acceptDirect'));
  // With a computer, pop up: which project to start in matters, so look each time (the new-task page always shows the project); with no computer only the mode is left, most people do not care, so start directly with what was remembered (Auto if none)
  const startNow = (where: string | null, how: TakeMode, act = 'accept') =>
    once('accept', async () => {
      setBusy(act);
      if (where) setChosen(where);
      if (!web && askMode && how !== keptMode) await people.setTakeMode(r.peer, how);
      await book?.accept(id, where ?? undefined);
      setBusy(null);
    });

  const onAct = async (b: Btn): Promise<unknown> => {
    if (!book) return;
    switch (b.act) {
      case 'accept':
      case 'acceptDirect':
        // With a computer: open the "Accept and start" page, pick project, mode and an added line like the new-task page; with no computer there is no choice, accept directly
        if (v.project) return navigation.navigate('AskStart', { id });
        return startNow(null, takeMode, b.act);
      case 'discuss':
        if (c.pc === 'none') return say(tr(K('noPcRead')));
        return takeIt({ what: 'discuss' });
      case 'ignore':
        // Return to the conversation with them at once, and the toast shows under the conversation (incoming spec section 4, item 4)
        leaveToast(r.peer, tr(K('ignoredToast'), { name }));
        void book.ignore(id, true);
        return toChat(navigation, r.peer);
      case 'decline':
        return setSheet('decline');
      case 'giveup':
        return setSheet('giveup');
      case 'sendWords':
        // Lock first, then send: mark it "sent" on the spot before sending, so the button is already gone on a second tap
        return once('sendWords', async () => {
          const text = v.words?.text;
          if (!text) return;
          await book.take(id, { what: 'sent' });
          if (!(await sayInChat(text))) await book.clearTap(id);
        });
      case 'editWords':
        return sayPage('words');
      case 'sendQuestion':
        // A person on the web cannot see the clone-to-clone questions and answers: send it into the chat as what I said, and close this card
        if (web)
          return once('sendQuestion', async () => {
            const text = v.words?.text;
            if (text && (await sayInChat(text))) await book.take(id, { what: 'drop_question' });
          });
        return once('sendQuestion', () => book.take(id, { what: 'send_question' }));
      case 'dropQuestion':
        // Close the card on the spot; if the computer did not manage it, a line is written and the card comes back
        return once('dropQuestion', () => book.take(id, { what: 'drop_question' }));
      case 'deliver':
      case 'redeliver':
      case 'deliverAsIs':
        // If the computer prepared the delivery (has take), leave delivery to the computer and never take the manual delivery path
        if (c.pc === 'none' && !take) return setSheet('hand');
        // The delivery contains something that looks like a password: ask first
        if (v.ask && !(await confirm({ ...v.ask, confirm: tr(K('deliverAnyway'), { name }), cancel: tr(K('think')), danger: true }))) return;
        await once('deliver', () => book.take(id, { what: 'deliver' }));
        return web ? toChat(navigation, r.peer) : undefined;
      case 'tellWeb':
        return toChat(navigation, r.peer);
      case 'deliverByHand':
        return take?.delivery ? onAct({ ...b, act: 'deliver' }) : setSheet('hand');
      case 'more':
        return sayPage('more');
      case 'goCheck':
      case 'goFix':
        return takeIt({ what: 'rework' });
      case 'stopRework':
        return takeIt({ what: 'stop_rework' });
      case 'tellCannot':
        draft('cannot');
        return setSheet('tell');
      case 'seenOk':
        return void book.seenOk(id);
      case 'startIn':
        return project ? void keepMode().then(() => takeIt({ what: 'start_in', project, ...(askMode ? { take_mode: takeMode } : {}) })) : undefined;
      case 'putOff':
        return takeIt({ what: 'put_off' });
      case 'retry':
        return void book.retry(id);
      case 'continue':
        return takeIt({ what: 'continue_in_task' });
      case 'openSpinoff':
        return v.block?.spinoff ? openAsk(navigation, v.block.spinoff.ask_id) : undefined;
    }
  };
  // With no computer: I finish it myself and tick item by item whether it is done before delivering (technical plan 4.6)
  const deliverByHand = (done: Record<string, boolean>) => once('hand', () => book?.deliver(id, { items: f.items.map((x) => ({ item_id: x.item_id, result: done[x.item_id] ? 'done' : 'not_done' })) }));

  // The drafted message: keep the last one of each kind (take_words); if I tapped to ask for a draft and it is not ready, a spinner beside it; the input can always be written by myself
  const wordsFor = (about: string) => r.self.take_words?.[about] ?? null;
  const drafting = (about: string) => c.pc !== 'none' && ((tap?.what === 'words' && tap.about === about) || (!!wordsIn(take, about) && wordsIn(take, about)!.text === undefined));
  const draft = (about: string) => {
    if (c.pc !== 'none' && !wordsFor(about) && !drafting(about)) takeIt({ what: 'words', about });
  };

  // "The task on the computer for this item" goes to the task on the computer that claimed it (take_pc); before starting there is only "Full brief" (CC-294)
  const taskPc = r.self.take_pc ?? r.self.pc;
  const fullRow = { key: 'full', title: tr(K('briefRow')), value: f.versions.length > 1 ? tr(K('versionN'), { n: f.versions.length }) : undefined, onPress: has('AskFull') ? () => navigation.navigate('AskFull', { id }) : undefined };
  const links =
    v.links === 'all'
      ? [
          ...(c.pc === 'none' && !r.self.task_id ? [] : [{ key: 'task', title: tr(K('taskRow')), value: projectOf(r) ?? undefined, onPress: r.self.task_id && taskPc ? () => navigation.navigate('TaskDetail', { id: qid(taskPc, r.self.task_id!) }) : undefined }]),
          ...(web ? [] : [{ key: 'win', title: tr('askWin.rowMine', { name }), value: winCount(winN, tr), onPress: has('AskWindow') ? () => navigation.navigate('AskWindow', { id }) : undefined }]),
          fullRow,
          { key: 'log', title: tr(K('allRow')), value: aiTalkCount(f) ? tr(K('aiTalk'), { n: aiTalkCount(f) }) : undefined, onPress: has('AskLog') ? () => navigation.navigate('AskLog', { id }) : undefined },
        ]
      : v.links === 'brief'
        ? [fullRow]
        : [];
  // How many items the split-off task has done (progress ring)
  const spin = v.block?.spinoff ? askBook()?.asks.get(v.block.spinoff.ask_id) : undefined;
  const spinProgress = spin ? { done: spin.f.items.filter((x) => spin.f.item_states[x.item_id] === 'done').length, total: spin.f.items.length } : undefined;

  const menu: MenuEntry[] = v.menu.map((m) => (m === 'giveup' ? { id: 'giveup', title: tr(K('giveupBtn')), symbol: 'stop.circle', destructive: true } : { id: 'profile', title: tr(K('seeProfile')), symbol: 'person.crop.circle' }));
  const right = menu.length ? (
    <MenuButton items={menu} onPick={(m) => (m === 'giveup' ? setSheet('giveup') : navigation.navigate('ContactProfile', { id: r.peer }))} say={tr(K('moreMenu'))}>
      <Drop height={44} say={tr(K('moreMenu'))} onPress={() => {}} style={{ width: 44 }} icon={<Sym name="ellipsis" else="more" size={17} color={t.text} />} />
    </MenuButton>
  ) : undefined;

  // Choose a project to start in: besides the projects the computer listed, the "Other projects" menu has other projects on my computer; before accepting the last row is "Do not start, leave it for now" (none after accepting)
  const pickOthers: MenuEntry[] = v.pick
    ? [...(c.projects ?? []).filter((p) => !v.pick!.options.some((o) => o.name === p)).map((p) => ({ id: `p:${p}`, title: p })), ...(v.pick.putOff ? [{ id: 'putoff', title: tr(K('putOff')) }] : [])]
    : [];
  // Which one is selected (same-name ones are told apart by id): the one the computer guessed is selected first
  const pickOpts = v.pick?.options ?? [];
  const guessed = v.pick?.chosen ? pickOpts.find((o) => o.name === v.pick!.chosen) : undefined;
  const pickNow = chosen ?? (guessed ? pickKey(guessed) : null);
  const pickOpt = pickOpts.find((o) => pickKey(o) === pickNow);
  const pickName = pickOpt?.name ?? pickNow;

  const oneLine = str(f.fields.one_line);
  const careful = str(f.fields.careful);

  // Answer the other side's clone: the same page (AskAnswerScreen) as on the side I entrusted from, not a bottom sheet
  const lookOf = (qid: string): string => {
    const x = r.self.look?.[qid];
    return x && typeof x === 'object' ? 'failed' : (x ?? '');
  };

  // Later exchanges (the same data as "all exchanges"): what people said on this item has to be read from the local message table
  const asksRev = useAsks();
  const [said, setSaid] = useState<Awaited<ReturnType<NonNullable<typeof book>['said']>>>([]);
  useEffect(() => {
    void askBook()?.said(id).then(setSaid);
  }, [id, asksRev]);
  const o = useViewOpts();
  // Progress lines that only say what it is busy with (not one more item done) do not go into the exchanges: the green line above the composer already says it, and one line per sentence is too noisy (the process stays folded, like the task conversation)
  // Which item is being done: like the task conversation page's list (Checklist) -- finished ones completed, while working the first unfinished one in_progress, the rest pending
  const checklist: Checklist | null = v.kind === 'working' && f.items.length
    ? (() => {
        let cur = false;
        return {
          at: '',
          items: f.items.map((x) => {
            const done = f.item_states?.[x.item_id] === 'done';
            const doing = !done && !cur && (cur = true);
            return { id: x.item_id, text: String(x.text ?? ''), status: done ? 'completed' : doing ? 'in_progress' : 'pending' };
          }),
        };
      })()
    : null;
  const story = useMemo(() => {
    // Which item is done is no longer one sentence per line: the list card below shows every item like the task conversation page; what it is busy with is written in the green line above the composer
    const progress = new Set(r.events.filter((e) => e.body.type === 'ask.progress').map((e) => e.msg_id));
    // This page only covers this item: what people say to each other (mine, theirs, the line when they accepted) is all in the chat and is not shown here
    return logRows(r, said, o).filter((x) => !progress.has(x.key) && x.kind !== 'human');
  }, [r, said, o]);
  const briefKey = f.steps.find((x) => x.type === 'ask.brief' && !x.skipped)?.event_id;

  // The block where I need to act now: where it stands, what needs deciding, buttons; placed last after the exchanges, and entry stops here
  const act = (
    <>
      {v.banner ? <Banner text={v.banner} /> : null}
      {/* My step did not reach the other side (decline, stop, accept...): tap to resend (self.unsent of M3a) */}
      {r.self.unsent ? <TroubleLine text={tr('contactChat.failed')} onRetry={() => void book?.resend(id)} /> : null}
      {v.trouble ? <TroubleLine text={v.trouble.text} onRetry={v.trouble.retry ? () => void book?.retry(id) : undefined} onLink={v.trouble.link ? () => navigation.navigate('ConnectComputer') : undefined} /> : null}
      {checklist ? (
        // In progress: the same list card as the task conversation page, a big ring in the card header "Step N", and below each item a green check when done, a spinner while in progress, an empty circle when not started
        <ChecklistCard list={checklist} live={c.pc === 'awake'} />
      ) : v.block ? (
        <StateBlock
          // The split-off item: write the new item's own name
          b={v.block.spinoff && spin ? { ...v.block, spinoff: { ...v.block.spinoff, title: cover(str(spin.f.fields.title)) || v.block.spinoff.title } } : v.block}
          onSmall={v.block.small ? () => void onAct(v.block!.small!) : undefined}
          onSpinoff={v.block.spinoff ? () => openAsk(navigation, v.block!.spinoff!.ask_id) : undefined}
          spinoffProgress={spinProgress}
          onLongQuote={v.block.quote ? theirs(v.block.quote, lastOf(['ask.review'])) : undefined}
        />
      ) : null}
      {v.pick ? <PickCard options={v.pick.options} chosen={pickNow} others={pickOthers} onChoose={setChosen} onOther={(x) => (x === 'putoff' ? takeIt({ what: 'put_off' }) : setChosen(x.slice(2)))} go={<PillButton label={pickName ? tr(K('startIn'), { project: pickName }) : tr(K('whereQ'))} kind="primary" disabled={!pickName} onPress={() => pickName && void once('start', async () => (await keepMode(), book?.take(id, { what: 'start_in', project: pickName, ...(pickOpt?.id ? { project_id: pickOpt.id } : {}), ...(askMode ? { take_mode: takeMode } : {}) })))} style={st.btn} feel="done" />} /> : null}
      {v.places ? <Places p={v.places} name={name} /> : null}
      {v.asked ? <Asked text={v.asked} note={v.aiNote} /> : null}
      {v.words ? <Words w={v.words} onEdit={() => sayPage('words')} /> : null}
      {v.decide.length || v.decided.length ? <Decide name={name} open={v.decide} done={v.decided} looking={Object.fromEntries(Object.keys(r.self.look ?? {}).map((k) => [k, lookOf(k)]))} onOpen={() => navigation.navigate('AskAnswer', { id })} /> : null}
      {v.sending ? <Sending x={v.sending} /> : null}
      {/* The two rows of the Accept screen are folded into the card that pops when tapping Accept; the card where the clone is unsure and I pick a project is still carried as before */}
      {askMode && !accepting ? <TakeModeLine name={name} mode={takeMode} remembered={!!keptMode && !modePick} onPick={setModePick} /> : null}
      {v.project && v.rows.length && !accepting ? <ProjectLine name={project} options={c.projects ?? []} onPick={setChosen} /> : null}
      {v.rows.length ? <Buttons rows={v.rows} onAct={onAct} busy={busy} /> : null}
      {v.since || v.cost || v.after ? (
        <View style={{ gap: 2 }}>
          {v.since ? <Gray center text={v.since} /> : null}
          {v.cost ? <Gray center text={v.cost} /> : null}
          {v.after ? <Gray center text={v.after} /> : null}
        </View>
      ) : null}
    </>
  );
  const hasAct = !!(v.banner || r.self.unsent || v.trouble || v.block || v.pick || v.places || v.asked || v.words || v.decide.length || v.decided.length || v.sending || v.rows.length || v.since || v.cost || v.after);
  // The green line above the composer: while working, write the last progress line the clone said
  const nowLine = v.kind === 'working' && c.pc === 'awake' && !v.trouble && !r.self.take_err ? str(f.progress?.text) || null : null;

  const card = (
    <GotCard title={cover(str(f.fields.title))}>
      {v.glance ? <Glance flat peer={r.peer} line={glanceLine(f, name, c.now, tr)} oneLine={oneLine || undefined} careful={careful || undefined} onLong={theirs([oneLine, careful].filter(Boolean).join('\n'))} /> : null}
      <AskFiles brief={f.fields} say={say} />
      <ItemList flat right={v.list.right} items={v.list.items} onOpen={setItem} onLong={(it) => theirs(it.text)?.()} pic={(it) => (it.pics?.length ? <Thumb f={it.pics[0]} small more={it.pics.length - 1} onPress={() => setBig(it)} /> : null)} />
      {links.length ? <Links flat rows={links} /> : null}
    </GotCard>
  );

  return (
    <View style={{ flex: 1 }}>
      <TakerPage
        title={cover(str(f.fields.title))}
        sub={shortProject(projectOf(r)) || tr(K('boxFrom'), { name })}
        right={right}
        toast={toast}
        onBack={() => navigation.goBack()}
        story={<Story rows={story} briefKey={briefKey} card={card} peer={r.peer} onTheirs={onTheirs} />}
        act={hasAct ? act : null}
        actKey={`${v.kind}:${v.rows.map((x) => x.map((b) => b.act).join(',')).join('|')}`}
        now={nowLine}
        // No composer: after starting, go straight to that task's conversation page and talk to the clone there; to talk to them, talk in the chat
        dock={null}
      />
      <Pictures files={big?.pics ?? []} at={big ? 0 : null} onClose={() => setBig(null)} />
      <EndSheet
        kind={sheet === 'giveup' ? 'giveup' : 'decline'}
        visible={sheet === 'decline' || sheet === 'giveup'}
        name={name}
        drafted={kept[sheet === 'giveup' ? 'giveup' : 'decline'] ?? wordsFor(sheet === 'giveup' ? 'giveup' : 'decline')}
        meaning={meaningOf(r.self.gloss, kept[sheet === 'giveup' ? 'giveup' : 'decline'] ?? wordsFor(sheet === 'giveup' ? 'giveup' : 'decline'))}
        busy={drafting(sheet === 'giveup' ? 'giveup' : 'decline')}
        onDraft={() => draft(sheet === 'giveup' ? 'giveup' : 'decline')}
        onQuiet={() => end(undefined)}
        onSend={(text) => end(text)}
        onClose={() => setSheet(null)}
      />
      <HandSheet web={web} visible={sheet === 'hand'} name={name} items={f.items.map((x) => ({ item_id: x.item_id, text: String(x.text ?? '') }))} onSend={(done) => (setSheet(null), void deliverByHand(done), web && toChat(navigation, r.peer))} onClose={() => setSheet(null)} />
      <TellSheet visible={sheet === 'tell'} name={name} drafted={wordsFor('cannot')} meaning={meaningOf(r.self.gloss, wordsFor('cannot'))} busy={drafting('cannot')} onSend={(text) => (setSheet(null), void sayInChat(text))} onClose={() => setSheet(null)} />
      <ItemSheet item={item} onClose={() => setItem(null)} />
      {reportNode}
    </View>
  );
}

const st = StyleSheet.create({
  btn: { minHeight: 50 },
});
