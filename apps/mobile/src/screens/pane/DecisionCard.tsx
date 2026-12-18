// The last "Needs your decision" card on the conversation page: what you have to decide, what happens on tapping, answer right here, scrolling along with the conversation.
// Display rules are in model.ts, what happens after tapping is in useAnswering.ts; the row on Home is HomeDecision in HomeRows, and the buttons are the same set on both sides.
import React, { useEffect, useState } from 'react';
import { Keyboard, Pressable, StyleSheet, Text, TextInput, View, type LayoutChangeEvent, type StyleProp, type ViewStyle } from 'react-native';
import { useTranslation } from 'react-i18next';
import { useRaised, useTheme } from '../../theme/ThemeProvider';
import { BigButton, Option, tone, toneText } from '../../ui/buttons';
import { DiffBlock } from '../../ui/Diff';
import { useDraft } from '../../ui/drafts.ts';
import { flat } from '../../ui/fmt.ts';
import { Shake } from '../../ui/kit';
import { haptic, Sym } from '../../ui/native';
import { Copyable } from '../../ui/Copyable';
import { SelText } from '../../ui/Selectable';
import { Sheet } from '../../ui/Sheet';
import { writeBox } from '../../ui/writeBox.ts';
import { answerLabel } from '../../decisions/answer.ts';
import { sync } from '../../sync/store.ts';
import { partChoice, partsChoice, type PartAnswer, type QuestionPart } from '../../sync/ledger.ts';
import { partsLabel, type CardView } from './model.ts';
import { splitAsk, splitRec } from './home.ts';
import { Effect, ems } from './HomeRows';
import { useAnswering } from './useAnswering.ts';

/** When the card was last made taller by the person themselves (opening "Write your own", typing one more line): the conversation page uses it to tell this from "new activity came", and the former does not show "New activity". */
let grewAt = 0;
export const cardGrewLately = (within = 600) => Date.now() - grewAt < within;

type Props = {
  v: CardView;
  computerOnline: boolean;
  deliveredHere?: boolean; // the card was withdrawn from the ledger because "this phone answered": the window received it
  onOpen: () => void; // release a new version: go to the release page
  onGone?: () => void; // the green check and grey bar have stayed long enough
  onDiff?: () => void; // merge: see what changed
  children?: React.ReactNode; // the full plan, big changes
  /** "None of these fit, write my own" at the bottom of a single-question card: the cursor jumps to the input box below; not shown if not given */
  onOwn?: () => void;
  /** Conversation page: typing in the "Write your own" box in the card (true; reported again when it moves to another box or grows one more line), finished and left (false). The conversation page then collapses the input box below first,
      and makes sure the box being typed in sits above the keyboard: before, two input boxes were stacked one above the other, and the empty one below covered the next question */
  onWriting?: (on: boolean) => void;
  /** Conversation page: the outer frame and the first line "which kind" are drawn and collapsed together with the card. When the card is collapsed even the frame is gone, so only that line of text is never left */
  frame?: StyleProp<ViewStyle>;
  label?: string;
  /** Conversation page: the position measured for the outer frame (needed to stay at the start of the card when opening with several questions) */
  onLayout?: (e: LayoutChangeEvent) => void;
};

export function DecisionCard({ frame, label, onLayout, ...p }: Props) {
  const t = useTheme();
  if (!frame) return <DecisionInside {...p} />;
  return (
    <DecisionInside
      {...p}
      wrap={(inside) => (
        <View style={frame} onLayout={onLayout}>
          {label ? <Text style={{ color: t.accentText, fontSize: 14, lineHeight: 18, fontWeight: '600' }}>{label}</Text> : null}
          {inside}
        </View>
      )}
    />
  );
}

function DecisionInside({ v, computerOnline, deliveredHere = false, onOpen, onGone, onDiff, onOwn, onWriting, children, wrap = (x) => x }: Omit<Props, 'frame' | 'label' | 'onLayout'> & { wrap?: (inside: React.ReactElement) => React.ReactElement }) {
  const t = useTheme();
  const raised = useRaised();
  const { t: tr } = useTranslation();
  const [rejecting, setRejecting] = useState(false);
  // Still there when leaving halfway and coming back
  const [reason, setReason] = useDraft(`reject:${v.id}`, '', (x) => !x);
  const { state, hidden, shakeAt, tap, locked, pill } = useAnswering({ v, computerOnline, deliveredHere, onGone, bare: true });
  const sub = [styles.sub, { color: t.textSub }];

  if (hidden) return null;
  if (state.kind === 'handled') return wrap(<Text style={sub}>{answerLabel(state, '', tr, v.title)}</Text>);

  // Sending a plan back needs a reason (TDPL); without text "Send back" cannot be tapped
  const press = (choiceId: string, label: string) => (v.kind === 'plan' && choiceId === 'reject' ? setRejecting(true) : tap(choiceId, label));
  // Side by side: a few permission buttons, two short ones; a long label gets a line each and does not wrap to two lines
  const short = (x: string) => ems(x) <= 7.5;
  const stacked = v.kind === 'permission' ? v.choices.length === 1 : v.choices.length !== 2 || !v.choices.every((c) => short(c.label));
  const lead = Math.max(0, (v.options ?? v.choices).findIndex((o) => splitRec(o.label).rec));
  // The first sentence of the question is the title, the rest in normal text; this round's summary is not written again, since Claude's own words are above it
  // Commands, plans and releases only state the thing itself: the line above already says which kind
  const ask = v.kind === 'question' ? splitAsk(v.title) : { head: v.short ?? v.title, rest: undefined };
  const many = (v.parts?.length ?? 0) > 1; // several questions at once: each has its own title, so "Answer 3 questions" is not written again
  const note = v.kind === 'question' && (v.inline || v.parts) ? undefined : v.note;
  const e = v.explain;
  // One sentence on what happens when tapped; the color is the weight: read-only green, changes local files blue, sends out or deletes red
  const impact = e && { read: t.greenText, local: t.blueFg, remote: t.redText, delete: t.redText, unknown: t.yellowText }[e.impact];

  return wrap(
    <View style={{ gap: 12, opacity: state.kind === 'expired' ? 0.5 : 1 }}>
      {/* The question text can be selected in place with a long press; the options are buttons, and a long press shows a "Copy" item */}
      {many && !ask.rest ? null : (
        <View style={{ gap: 12 }}>
          {many ? null : <SelText lineBreakStrategyIOS="standard" style={[styles.title, { color: t.text }]}>{ask.head}</SelText>}
          {ask.rest ? <SelText style={[styles.body, { color: t.textBody }]}>{ask.rest}</SelText> : null}
        </View>
      )}
      {v.subtitle ? <Text style={[sub, { marginTop: -8 }]}>{flat(v.subtitle)}</Text> : null}
      {children}
      {v.merge ? <Done m={v.merge} onDiff={onDiff} /> : null}
      {e ? (
        <View style={{ gap: 6 }}>
          <Text style={[styles.body, { color: impact, fontWeight: '600' }]}>{e.impactText}</Text>
          {e.steps.map((s, i) => <Line key={i} mark={e.head ? `${i + 1}.` : undefined} text={s} />)}
          {e.more ? <Text style={sub}>{e.more}</Text> : null}
        </View>
      ) : null}
      {v.body ? <Effect command={v.body} lines={5} /> : null}
      {v.lines?.length && !v.parts ? <View style={{ gap: 4 }}>{v.lines.map((x, i) => <Line key={i} mark="•" text={x} />)}</View> : null}
      {v.diff ? <DiffBlock lines={v.diff} /> : null}
      {note ? <Text style={sub}>{note}</Text> : null}
      {v.fold ? <Fold f={v.fold} /> : null}

      {v.parts ? (
        // Several questions at once, several choices in one question: send together once all are answered
        <Parts
          key={v.id}
          id={v.id}
          parts={v.parts}
          locked={locked}
          sending={state.kind !== 'idle' && 'choice' in state ? answerLabel(state, '', tr) : undefined}
          status={pill(locked)}
          shakeAt={shakeAt}
          onWriting={onWriting}
          onSend={(choice) => tap(choice, partsLabel(v.parts!, choice, tr))}
        />
      ) : null}
      {/* The buttons are the same set as the card expanded on Home, dark to light: the recommended one, or the first if none is marked, solid orange; other options of a question one shade lighter; reject and "didn't understand" faintest */}
      {v.inline && v.options ? (
        <Shake at={shakeAt} style={styles.choices}>
          {v.options.map((o, i) => {
            const selected = 'choice' in state && state.choice === o.label && locked;
            const { label } = splitRec(o.label);
            return (
              <Copyable key={o.id} text={o.description?.trim() ? `${label}：${o.description.trim()}` : label} corner={18}>
                <Option lead={i === lead} label={selected ? answerLabel(state, label, tr) : label} note={selected ? undefined : o.description} status={pill(selected)} disabled={locked} faded={locked && !selected} onPress={() => press(o.id, o.label)} />
              </Copyable>
            );
          })}
        </Shake>
      ) : v.inline && v.choices.length > 0 ? (
        <Shake at={shakeAt} style={stacked ? styles.choices : [styles.choices, { flexDirection: 'row' }]}>
          {v.choices
            // After side-by-side buttons are sent: the tapped one fills the whole row and says "Sending \"Allow\"...", the others fade out (with three side by side it wrapped to four lines in a narrow button, seen in a simulator recording)
            .filter((c) => stacked || !locked || !('choice' in state) || !v.choices.some((x) => x.label === state.choice) || state.choice === c.label)
            .map((c, i) => {
              const selected = 'choice' in state && state.choice === c.label && locked;
              // The "Got it" of "go back to the computer to do it" is one shade lighter, not solid orange
              const main = v.kind === 'question' ? i === lead && !v.atComputer : !!c.primary;
              return (
                <BigButton
                  key={c.id}
                  n={main ? 1 : v.kind === 'question' ? 2 : 3}
                  label={selected ? answerLabel(state, c.label, tr) : c.label}
                  status={pill(selected)}
                  disabled={locked && !selected}
                  onPress={locked ? undefined : () => press(c.id, c.label)}
                  style={stacked ? { alignSelf: 'stretch' } : { flex: main && v.kind !== 'question' ? 1.4 : 1 }}
                />
              );
            })}
        </Shake>
      ) : null}
      {/* A single question: under the options a row "None of these fit, write my own", looking the same as that row in the several-questions card; tapping puts the cursor in the input box below,
          without opening another input box */}
      {onOwn && v.kind === 'question' && v.inline && !v.parts && !v.noOwn && !locked ? (
        <Pressable accessibilityRole="button" onPress={onOwn} style={[styles.pick, tone(t, 3)]}>
          <Sym name="square.and.pencil" else="typeQuestion" size={19} weight="regular" color={t.textSub} />
          <Text style={{ flex: 1, color: t.text, fontWeight: '600', fontSize: 17, lineHeight: 23 }}>{tr('detail.ownSingle')}</Text>
        </Pressable>
      ) : null}
      {v.inline && v.extras?.length && !locked ? v.extras.map((c) => <BigButton key={c.id} n={3} label={c.label} onPress={() => tap(c.id, c.label)} />) : null}
      {v.kind === 'release' ? <BigButton n={1} label={tr('tasks.goRelease')} onPress={onOpen} /> : null}
      {/* This task asked for the 3rd time within 10 minutes: "It keeps running commands, asking you one by one" and a one-tap hands-off:
          first allow this one, then change this task to regular auto, with no time limit, and it can be changed back in the task */}
      {v.pause && state.kind === 'idle' ? (
        <View style={{ gap: 8 }}>
          <BigButton
            n={3}
            label={tr('pane.autoFromNow')}
            onPress={() => {
              const allow = v.choices.find((c) => c.id === 'allow');
              if (allow) press(allow.id, allow.label);
              sync.setTier(v.taskId, 'auto');
            }}
          />
          <Text style={sub}>{tr('pane.autoFromNowSmall')}</Text>
        </View>
      ) : null}
      {v.sayNote && state.kind === 'idle' ? <Text style={sub}>{v.sayNote}</Text> : null}
      {v.kind === 'plan' && state.kind === 'idle' ? <Text style={sub}>{tr('detail.planNote')}</Text> : null}
      {state.kind === 'failed' || state.kind === 'expired' ? <Text style={[styles.sub, { color: t.redText }]}>{answerLabel(state, '', tr)}</Text> : null}

      <Sheet visible={rejecting} onDismiss={() => setRejecting(false)} title={tr('detail.rejectTitle')}>
        <TextInput
          autoFocus
          multiline
          value={reason}
          onChangeText={setReason}
          maxLength={2000}
          placeholder={tr('detail.rejectPlaceholder')}
          placeholderTextColor={t.textSub}
          accessibilityLabel={tr('detail.rejectTitle')}
          style={[writeBox.own, { color: t.text, backgroundColor: raised.card }]}
        />
        <BigButton
          n={1}
          label={tr('detail.rejectSend')}
          disabled={!reason.trim()}
          onPress={() => {
            setRejecting(false);
            tap('reject', tr('pane.reject'), reason.trim());
          }}
        />
      </Sheet>
    </View>,
  );
}

/** One item: a number or a dot in front, text aligned when it wraps */
function Line({ mark, text }: { mark?: string; text: string }) {
  const t = useTheme();
  return (
    <View style={{ flexDirection: 'row', gap: 6 }}>
      {mark ? <Text style={[styles.body, { color: t.textSub, fontVariant: ['tabular-nums'] }]}>{mark}</Text> : null}
      <Text style={[styles.body, { flex: 1, color: t.text }]}>{text}</Text>
    </View>
  );
}

/** The several questions asked at once, or one question with several choices: tick them one by one, the last row "None of these, write my own"; it can only be sent once all are answered. */
export function Parts({ id, parts, locked, sending, status, shakeAt, onSend, onWriting, note, subs, headed, titleOf, onPicked }: { /** A single-choice item was tapped: the top and bottom edges of the next question (or the send button when all are answered), measured as distance from the top of this block; the delegate-writing page uses it to move down question by question. Unchanged if not given */ onPicked?: (next: { y: number; h: number } | null) => void; /** Lay out the question title yourself (the reply card of a task: long-press to report, indecent ones covered first); unchanged if not given */ titleOf?: (i: number, style: any) => React.ReactNode; /** The line under the send button (the delegate card and the reply-to-their-clone card each write their own); unchanged if not given */ note?: string; /** A grey line under each question (which item it was asked at) */ subs?: (string | undefined)[]; /** Also write the question when there is only one (elsewhere the question is in the card header) */ headed?: boolean; id: string; parts: QuestionPart[]; locked: boolean; sending?: string; status?: 'busy' | 'done'; shakeAt: number; onSend: (choice: string) => void; onWriting?: (on: boolean) => void }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const [answers, setAnswers] = useDraft<PartAnswer[]>(`parts:${id}`, parts.map(() => ({ picks: [], words: '', writing: false })), (a) => a.every((x) => !x.picks.length && !x.words && !x.writing));
  const set = (i: number, f: (a: PartAnswer) => PartAnswer) => setAnswers((all) => all.map((a, j) => (j === i ? f(a) : a)));
  // Which question's "Write your own" box the cursor is in: when typing, tell the conversation page (it collapses the input box below first); the box collapsing or the card disappearing both count as finished
  const [at, setAt] = useState<number | null>(null);
  const typing = at !== null && !!answers[at]?.writing && !locked;
  const tell = React.useRef(onWriting);
  tell.current = onWriting;
  // Moving to another question's box: leave the old one first and then enter the new one, and in between do not report "finished", so the input box below does not flash for one frame
  useEffect(() => {
    if (typing) return tell.current?.(true);
    const timer = setTimeout(() => tell.current?.(false), 80);
    return () => clearTimeout(timer);
  }, [typing, at]);
  useEffect(() => () => tell.current?.(false), []);
  const one = parts.length === 1;
  // One question is sent the way a one-question card sends, several are sent together
  const choice = one ? partChoice(parts[0], answers[0]) : partsChoice(parts, answers);
  const left = parts.filter((q, i) => partChoice(q, answers[i]) === undefined).length;
  // Tell single from multiple choice at a glance: a square box where several can be chosen, a circle where only one can, same as the Mac; "None of these, write my own" follows that question
  const tick = (on: boolean, many: boolean) =>
    many ? (
      <Sym name={on ? 'checkmark.square.fill' : 'square'} else={on ? 'pickManyOn' : 'pickMany'} size={21} weight="regular" color={on ? t.accentText : t.textSub} />
    ) : (
      <Sym name={on ? 'checkmark.circle.fill' : 'circle'} else={on ? 'pickOneOn' : 'pickOne'} size={21} weight="regular" color={on ? t.accentText : t.textSub} />
    );
  const row = (on: boolean) => [styles.pick, tone(t, on ? 2 : 3), { opacity: locked && !on ? 0.4 : 1 }];
  // How far each question and the send button are from the top of this block (used by onPicked)
  const ys = React.useRef<{ y: number; h: number }[]>([]);
  const at$ = (i: number) => (e: { nativeEvent: { layout: { y: number; height: number } } }) => (ys.current[i] = { y: e.nativeEvent.layout.y, h: e.nativeEvent.layout.height });
  return (
    <View style={{ gap: 24 }}>
      {parts.map((q, i) => {
        const a = answers[i] ?? { picks: [], words: '', writing: false };
        return (
          <View key={i} onLayout={onPicked ? at$(i) : undefined} style={{ gap: 10 }}>
            {/* Which one and how many: you can tell there are more before and after wherever you stop (it opens on the last question, so you would not know there were earlier ones) */}
            {one ? null : <Text style={{ color: t.accentText, fontSize: 14, lineHeight: 18, fontWeight: '600', marginBottom: -4 }}>{tr('detail.partOf', { i: i + 1, n: parts.length })}</Text>}
            {one && !headed ? null : titleOf ? titleOf(i, [styles.title, { color: t.text }]) : <SelText lineBreakStrategyIOS="standard" style={[styles.title, { color: t.text }]}>{q.question}</SelText>}
            {subs?.[i] ? <Text style={[styles.sub, { color: t.textBody, marginTop: -4 }]}>{subs[i]}</Text> : null}
            {/* Write one line saying how many can be chosen, even for a single question (looking at the box at the start of the row alone does not always tell, 2026-12-10) */}
            {q.multi ? <Text style={[styles.sub, { color: t.textSub, marginTop: one && !headed ? 0 : -6 }]}>{tr('detail.pickSeveral')}</Text> : null}
            {q.options.map((o) => {
              const on = !a.writing && a.picks.includes(o.id);
              return (
                <Pressable
                  key={o.id}
                  accessibilityRole={q.multi ? 'checkbox' : 'radio'}
                  accessibilityState={{ checked: on, disabled: locked }}
                  disabled={locked}
                  onPress={() => (haptic('pick'), set(i, (x) => ({ ...x, writing: false, picks: q.multi ? (x.picks.includes(o.id) ? x.picks.filter((p) => p !== o.id) : [...x.picks, o.id]) : [o.id] })), !q.multi && onPicked ? setTimeout(() => onPicked(ys.current[i + 1] ?? null), 0) : undefined)}
                  style={row(on)}
                >
                  {tick(on, !!q.multi)}
                  <View style={{ flex: 1, gap: 2 }}>
                    <Text style={{ color: on ? toneText(t, 2) : t.text, fontWeight: '600', fontSize: 17, lineHeight: 23 }}>{splitRec(o.label).label}</Text>
                    {o.description ? <Text style={{ color: t.textBody, fontSize: 15, lineHeight: 20 }}>{o.description}</Text> : null}
                  </View>
                </Pressable>
              );
            })}
            <Pressable accessibilityRole="button" accessibilityState={{ selected: a.writing, disabled: locked }} disabled={locked} onPress={() => ((grewAt = Date.now()), set(i, (x) => ({ ...x, writing: !x.writing })))} style={row(a.writing)}>
              {tick(a.writing, !!q.multi)}
              <Text style={{ flex: 1, color: a.writing ? toneText(t, 2) : t.text, fontWeight: '600', fontSize: 17, lineHeight: 23 }}>{tr('detail.ownRow')}</Text>
            </Pressable>
            {a.writing ? (
              <TextInput
                autoFocus
                multiline
                editable={!locked}
                value={a.words}
                onChangeText={(w) => set(i, (x) => ({ ...x, words: w }))}
                onFocus={() => setAt(i)}
                onBlur={() => setAt((x) => (x === i ? null : x))}
                onContentSizeChange={() => ((grewAt = Date.now()), typing && at === i ? tell.current?.(true) : undefined)}
                maxLength={2000}
                placeholder={tr('detail.ownPlaceholder')}
                placeholderTextColor={t.textSub}
                accessibilityLabel={tr('detail.ownRow')}
                style={[writeBox.own, { color: t.text, backgroundColor: t.card }]}
              />
            ) : null}
          </View>
        );
      })}
      {/* After sending the keyboard collapses, the same as the input box (the keyboard used to stay up after sending text typed in a "Write your own" box) */}
      <View onLayout={onPicked ? at$(parts.length) : undefined}>
      <Shake at={shakeAt} style={{ gap: 8 }}>
        <BigButton n={choice || locked ? 1 : 3} status={status} label={sending ?? (left && !one ? tr('detail.partsLeft', { n: left }) : tr('detail.sendParts'))} disabled={!choice} onPress={choice && !locked ? () => (Keyboard.dismiss(), onSend(choice)) : undefined} />
        {locked || (one && !note) ? null : <Text style={[styles.sub, { color: t.textSub, textAlign: 'center' }]}>{note ?? tr('detail.partsNote')}</Text>}
      </Shake>
      </View>
    </View>
  );
}

/** Merge card: which things were done this time (Claude's last words if they cannot be read), which files changed, all spread open (what was done is the core; the detail page does not collapse). */
function Done({ m, onDiff }: { m: NonNullable<CardView['merge']>; onDiff?: () => void }) {
  const t = useTheme();
  return (
    <View style={{ gap: 10 }}>
      {m.subjects?.length ? <View style={{ gap: 4 }}>{m.subjects.map((x, i) => <Line key={i} mark="•" text={x} />)}</View> : null}
      {m.didOnFace && m.did ? <Text style={[styles.body, { color: t.text }]}>{m.did}</Text> : null}
      {m.files ? (
        <Pressable accessibilityRole="button" disabled={!onDiff} onPress={onDiff} hitSlop={8} style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 6, opacity: pressed ? 0.5 : 1 })}>
          <Text style={[styles.sub, { flex: 1, color: t.textSub }]}>{m.filesAll ?? m.files}</Text>
          {onDiff ? <Sym name="chevron.right" else="chevronRight" size={11} color={t.textSub} /> : null}
        </Pressable>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  title: { fontSize: 18, fontWeight: '700', lineHeight: 25 },
  body: { fontSize: 16, lineHeight: 22 },
  sub: { fontSize: 15, lineHeight: 20 },
  choices: { gap: 10, marginTop: 2 },
  pick: { flexDirection: 'row', alignItems: 'center', gap: 10, borderRadius: 22, borderCurve: 'continuous', paddingLeft: 14, paddingRight: 18, paddingVertical: 12, minHeight: 50 },
});

/** A collapsed section (the task description of "Suggest a new task"): collapsed by default, tap to expand the full text, long-press to select text in place. */
function Fold({ f }: { f: NonNullable<CardView['fold']> }) {
  const t = useTheme();
  const [open, setOpen] = useState(false);
  return (
    <View style={{ gap: 6 }}>
      <Pressable accessibilityRole="button" accessibilityState={{ expanded: open }} onPress={() => setOpen((x) => !x)} hitSlop={8}>
        <Text style={[styles.sub, { color: t.accentText, fontWeight: '600' }]}>{open ? f.less : f.label}</Text>
      </Pressable>
      {open ? (
        <SelText style={[styles.body, { color: t.textBody }]}>{f.text}</SelText>
      ) : null}
    </View>
  );
}
