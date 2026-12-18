// One "waiting for your decision" card from tap to collapse: answer state is in decisions/answer.ts; delivery relies on the sync core (msg.ack and the final result).
// Shared by the Home row (HomeRows) and the conversation page card (DecisionCard); the question handed back to the window (from_window) also goes through here.
import { useEffect, useReducer, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { animateNextLayout, DELIVERED_HOLD_MS, useReduceMotion } from '../../ui/kit';
import { haptic } from '../../ui/native';
import { reduceAnswer, type AnswerEvent, type AnswerState } from '../../decisions/answer.ts';
import { computerOf, sync, useSendStatus, useSyncPick } from '../../sync/store.ts';
import { partsLabel, type CardView } from './model.ts';

const HANDLED_LINGER_MS = 5000;
/** How long the row a permission card shrinks into stays after answering (about 3 seconds in total, same as the Mac) */
const HANDED_LINE_MS = 2000;

/**
 * The whole life of a card from tap to collapse: sending, PC recorded it, window received it, not delivered, expired, answered elsewhere first. Shared by task details, the decision list, and Home rows.
 */
export function useAnswering({ v, computerOnline, handledOnPc = false, deliveredHere = false, onGone, bare = false }: { v: CardView; computerOnline: boolean; handledOnPc?: boolean; deliveredHere?: boolean; onGone?: () => void; bare?: boolean }) {
  const { t: tr } = useTranslation();
  // The PC has just gone quiet but it's not yet the half minute before we say offline: the page treats it as still online, but the answer must honestly say "delivered once the PC is back online"
  const { silent } = useSyncPick((x) => ({ silent: !!computerOf(x, v.id)?.quiet }));
  computerOnline = computerOnline && !silent;
  const [state, dispatch] = useReducer((s: AnswerState, e: AnswerEvent) => reduceAnswer(s, e), { kind: 'idle' } as AnswerState);
  const [msgId, setMsgId] = useState<string | null>(null);
  const status = useSendStatus(msgId);
  const goneRef = useRef(onGone);
  goneRef.current = onGone;
  const reduce = useReduceMotion();
  // Green check held long enough, gray bar held long enough: collapse (the content below slides up smoothly)
  const [hidden, setHidden] = useState(false);
  // The moment of not delivered / expired: the button shakes lightly
  const [shakeAt, setShakeAt] = useState(0);

  // On reopening the app, this card still has an undelivered answer (resent from the encrypted local cache): the card keeps showing "Sending / delivered once the PC is online" and doesn't allow answering again
  useEffect(() => {
    const p = sync.pendingAnswer(v.id);
    if (!p) return;
    setMsgId(p.msgId);
    const label = v.parts && p.choice
      ? partsLabel(v.parts, p.choice, tr)
      : v.choices.find((c) => c.id === p.choice)?.label ?? p.choice ?? '';
    dispatch({ type: 'tap', choice: label, now: Date.now(), computerOnline });
    // Check only once when the card appears
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [v.id]);

  // Haptic: once at the moment the tap takes effect (in tap below), not again when the window accepts it;
  // Answered elsewhere is something that happened in the background, no haptic. If the PC later says it failed or it expired, add one "failed" haptic
  useEffect(() => {
    if (state.kind === 'failed' || state.kind === 'expired') haptic('fail');
  }, [state.kind]);

  // While sending, check every 500 ms: 5 seconds with no confirmation says "still sending", 30 seconds counts as not delivered
  useEffect(() => {
    if (state.kind !== 'sending' && state.kind !== 'slow') return;
    const timer = setInterval(() => dispatch({ type: 'tick', now: Date.now() }), 500);
    return () => clearInterval(timer);
  }, [state.kind]);
  // The link between phone and relay is down: only then does an in-flight answer count as not delivered (down for 5+ seconds; a brief drop often reconnects right away)
  const link = useSyncPick((v) => ({ relayUp: v.relayUp }));
  useEffect(() => {
    if (link.relayUp || (state.kind !== 'sending' && state.kind !== 'slow')) return;
    const timer = setTimeout(() => dispatch({ type: 'down' }), 5000);
    return () => clearTimeout(timer);
  }, [link.relayUp, state.kind]);

  // Sync core delivery state -> card state: PC recorded it (msg.ack) is still spinning, window accepted it (applied) counts as received
  useEffect(() => {
    if (!status) return;
    if (status.kind === 'acked') dispatch({ type: 'ack', now: Date.now() });
    else if (status.kind === 'expired') dispatch({ type: 'expire' });
    else if (status.kind === 'done') {
      const o = status.result.outcome;
      if (o === 'applied') dispatch({ type: 'delivered' });
      else if (o === 'handled_on_pc' || o === 'handled_by_other_phone' || o === 'not_waiting') dispatch({ type: 'handled' });
      else if (o === 'failed') dispatch({ type: 'fail' });
      else dispatch({ type: 'expire' });
    }
  }, [status]);

  useEffect(() => {
    if (handledOnPc) dispatch({ type: 'handled' });
  }, [handledOnPc]);

  useEffect(() => {
    if (!deliveredHere) return;
    // Answered on another page (this card wasn't tapped here): there's no green check to show, so collapse smoothly
    if (state.kind === 'idle') {
      animateNextLayout(reduce);
      setHidden(true);
      goneRef.current?.();
    } else dispatch({ type: 'delivered' });
    // Check only once at the moment the card is withdrawn
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deliveredHere]);

  useEffect(() => {
    if (state.kind === 'failed' || state.kind === 'expired') setShakeAt(Date.now());
  }, [state.kind]);

  // "Window received" stays a second, the gray bar and expired card five seconds, then collapse smoothly. After a permission card is received it first shrinks to one row "{title} · Allowed" and stays two seconds,
  // before the next one slides up (a new card taking the old position would look like the tap didn't remove it)
  const [handedLine, setHandedLine] = useState(false);
  // Which one was tapped ("Allow" or "Deny"), written truthfully when shrunk to a row
  const [chosen, setChosen] = useState<string | null>(null);
  useEffect(() => {
    if (state.kind !== 'sent' && state.kind !== 'handled' && state.kind !== 'expired') return;
    const line = state.kind === 'sent' && v.kind === 'permission' && !bare;
    const timer = setTimeout(() => {
      animateNextLayout(reduce);
      if (line) {
        setHandedLine(true);
        return;
      }
      setHidden(true);
      goneRef.current?.();
    }, state.kind === 'sent' ? DELIVERED_HOLD_MS : HANDLED_LINGER_MS);
    return () => clearTimeout(timer);
  }, [state.kind, reduce, v.kind, bare]);
  useEffect(() => {
    if (!handedLine) return;
    const timer = setTimeout(() => {
      animateNextLayout(reduce);
      setHidden(true);
      goneRef.current?.();
    }, HANDED_LINE_MS);
    return () => clearTimeout(timer);
  }, [handedLine, reduce]);

  const tap = (choiceId: string, label: string, why?: string) => {
    // Tapping the same one again: resends the same message and the PC executes it once; if that one already has a result (it failed), send a new one
    const again = state.kind === 'failed' && state.choice === label && !!msgId && !why && sync.resendNow(msgId);
    if (!again) {
      if (msgId) sync.cancel(msgId);
      setMsgId(sync.answer(v.id, choiceId, why));
    }
    setChosen(choiceId);
    // Merge and publish are big things, the "succeeded" kind; allow, deny, answer are small things, a crisp tap, allow and deny the same
    haptic(v.kind === 'merge' || v.kind === 'release' ? 'big' : 'done');
    animateNextLayout(reduce); // Other buttons fade out, the tapped one fills smoothly
    dispatch({ type: 'tap', choice: label, now: Date.now(), computerOnline });
  };

  const locked = state.kind === 'sending' || state.kind === 'slow' || state.kind === 'taken' || state.kind === 'queued' || state.kind === 'sent' || state.kind === 'expired';
  // The tapped button: shows a check on tap (sending happens in the background); only after 5 seconds without a PC reply does it turn into a spinner "still sending"
  const pill = (sel: boolean): 'busy' | 'done' | undefined =>
    !sel ? undefined : state.kind === 'sent' || state.kind === 'sending' || state.kind === 'taken' ? 'done' : state.kind === 'slow' ? 'busy' : undefined;
  return { state, hidden, handedLine, chosen, shakeAt, tap, locked, pill };
}
