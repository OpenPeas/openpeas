// Blocks of the taking side's page (following the samples TakeNew / TakeDoing / TakeDiffer / OnWhere and others; incoming and deliver specs).
// They only draw; what to show is decided by incomingView.ts. They can be merged into one once screens/ask/parts.tsx is written.
// Rules: everything tappable has a role and a name, tap targets are at least 44; text is at least 13; long item names and long project names are cut to one line, body text is not.
import React, { useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { useTheme } from '../../theme/ThemeProvider';
import { animateNextLayout, Chevron, PillButton, Spinner } from '../../ui/kit';
import { Glass, Sym } from '../../ui/native';
import { tone, toneText } from '../../ui/buttons';
import { ProgressRing } from '../../ui/ProgressRing';
import { noOrphan } from '../../ui/fmt.ts';
import { Person } from './parts';
import { MenuButton, type MenuEntry } from '../../ui/menu';
import type { Block, Btn, InView, ItemView } from './incomingView.ts';
import type { Question } from '../../people/ask/fold.ts';
import { TAKE_MODES, type TakeMode } from '../../people/contactMeta.ts';
import { useCover, Words as Covered } from './parts';
import { addMeaning, splitMeaning } from '../../people/ask/gloss.ts';
import { Meant, meanStyle } from './Meant';

const K = (k: string) => `ask.in.${k}`;

/** Words from the other side: if they hit the objectionable-word list they are covered first, tap to look (same sentence and same list as the conversation page) */
export function Their({ text, style, wrap }: { text: string; style: object | object[]; /** Keep the last line from being just one or two characters */ wrap?: boolean }) {
  // Use Words from screens/ask/parts.tsx: which sentences to cover is given by Covered (useCovered) outside the whole page; looking once counts as seen on every page and in the conversation (revealWords)
  return <Covered x={text} wrap={wrap} style={style} />;
}

/** Before delivery: what the clone decided for me */
export function Sending({ x }: { x: NonNullable<InView['sending']> }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  return (
    <View style={{ gap: 8 }}>
      <Head title={tr(K('decisionsHead'))} />
      <View style={[s.card, { backgroundColor: t.card, gap: 10 }]}>
        {x.decisions.map((d, i) => (
          <View key={i} style={{ gap: 5 }}>
            <Meant x={d.text} style={[s.body, { color: t.text }]} />
            {d.chose ? <Meant x={tr(K('chose'), { x: d.chose })} style={[s.small, { color: t.textBody }]} /> : null}
          </View>
        ))}
      </View>
    </View>
  );
}

/** What the clone did this time: show two lines first; a small arrow only appears when there really is more, tap to see it all (tap again to fold) */
function Did({ text: all }: { text: string }) {
  const t = useTheme();
  const [open, setOpen] = useState(false);
  // Written in the other side's language, with a meaning paragraph below: each shows two lines, otherwise nothing at all can be understood while folded
  const [longs, setLongs] = useState([false, false]);
  const long = longs[0] || longs[1];
  const [text, mean] = splitMeaning(all);
  const body = [s.body, { color: t.text }];
  const parts: [string, object][] = [[text, body], ...(mean ? [[mean, meanStyle(body, t.textSub)] as [string, object]] : [])];
  return (
    <Pressable accessibilityRole={long ? 'button' : 'text'} accessibilityState={long ? { expanded: open } : undefined} accessibilityLabel={parts.map(([x]) => x).join('\n')} disabled={!long} onPress={() => (animateNextLayout(), setOpen(!open))} style={{ flexDirection: 'row', alignItems: 'flex-end', gap: 8 }}>
      <View style={{ flex: 1, gap: 3 }}>
        {parts.map(([x, style], i) => (
          <Text key={i} numberOfLines={open ? undefined : 2} style={style}>{noOrphan(x)}</Text>
        ))}
        {/* A hidden copy: measure how many lines it really has, and only give a tap when it is more than two */}
        <View pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={s.measure}>
          {parts.map(([x, style], i) => (
            <Text key={i} onTextLayout={(e) => { const n = e.nativeEvent.lines.length > 2; setLongs((was) => (was[i] === n ? was : was.map((y, k) => (k === i ? n : y)))); }} style={style}>{noOrphan(x)}</Text>
          ))}
        </View>
      </View>
      {long ? <View style={{ height: 26, justifyContent: 'center' }}><Sym name={open ? 'chevron.up' : 'chevron.down'} else={open ? 'chevronUp' : 'chevronDown'} size={12} color={t.accentText} /></View> : null}
    </Pressable>
  );
}

/** The top block: orange (waiting on me) or white (not waiting on me) */
export function StateBlock({ b, onSmall, onSpinoff, spinoffProgress, onLongQuote }: { b: Block; onSmall?: () => void; onSpinoff?: () => void; spinoffProgress?: { done: number; total: number }; /** Long press on the other side's original words: copy, report */ onLongQuote?: () => void }) {
  const t = useTheme();
  // Quote marks follow the UI language (CJK corner brackets for Chinese, curly quotes for English)
  const [open, close] = useTranslation().t('ask.quote', { x: '\n' }).split('\n');
  return (
    <View style={[s.block, b.alert ? { backgroundColor: t.dangerBg } : b.orange ? { backgroundColor: t.optionSoft, borderColor: t.openBorder, borderWidth: StyleSheet.hairlineWidth } : { backgroundColor: t.card }]} accessibilityLiveRegion="polite">
      <View style={b.progress && !b.alert ? s.withRing : null}>
      {b.progress && !b.alert ? <ProgressRing done={b.progress.done} total={b.progress.total} size={50} /> : null}
      <View style={[b.progress && !b.alert ? { flex: 1 } : null, { gap: b.progress && !b.alert ? 2 : 6 }]}>
      <View style={s.blockHead}>
        {b.spin ? <View style={{ paddingTop: 1 }}><Spinner small /></View> : b.alert ? <Sym name="exclamationmark.triangle.fill" else="typeQuestion" size={18} color={t.redText} /> : b.orange && !b.progress ? <View style={[s.dot, { backgroundColor: t.accent }]} /> : null}
        <Text accessibilityRole="header" style={[s.blockTitle, { color: b.alert ? t.redText : b.orange ? t.accentText : t.text }]}>
          {noOrphan(b.title)}
        </Text>
      </View>
      {b.did && !b.alert ? <Did key={b.did} text={b.did} /> : null}
      {/* The lines may contain words the other side wrote ("What {name} could not see is this item: ..."): if an objectionable word hits, the whole line is covered first */}
      {b.lines.map((x, i) => (
        <Their key={i} text={x} wrap style={[s.body, { color: t.textBody }]} />
      ))}
      {b.did && b.alert ? <Did key={b.did} text={b.did} /> : null}
      {b.quote ? (
        <Text onLongPress={onLongQuote} style={[s.body, { color: t.text }]}>
          {open}
          <Their text={b.quote} style={[s.body, { color: t.text }]} />
          {close}
        </Text>
      ) : null}
      </View>
      </View>
      {b.tail?.map((x, i) => (
        <Their key={`t${i}`} text={x} wrap style={[s.body, { color: t.textBody }]} />
      ))}
      {b.spinoff ? (
        <Pressable accessibilityRole="button" accessibilityLabel={`${b.spinoff.title}，${b.spinoff.line}`} onPress={onSpinoff} style={({ pressed }) => [s.spinoff, { backgroundColor: t.grouped, opacity: pressed ? 0.6 : 1 }]}>
          {spinoffProgress ? (
            <ProgressRing done={spinoffProgress.done} total={spinoffProgress.total} size={40} />
          ) : null}
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text numberOfLines={1} style={[s.small, { color: t.textSub }]}>
              {b.spinoff.line}
            </Text>
            <Text numberOfLines={2} style={[s.rowTitle, { color: t.text }]}>
              {b.spinoff.title}
            </Text>
          </View>
          <Chevron />
        </Pressable>
      ) : null}
      {b.small ? <PillButton label={b.small.label} onPress={onSmall} compact style={{ alignSelf: 'flex-start', marginTop: 4, ...(b.orange ? { backgroundColor: t.card } : {}) }} /> : null}
      {b.smallDone ? <Text style={[s.small, { color: t.textSub }]}>{b.smallDone}</Text> : null}
    </View>
  );
}

/** One light orange line "{name} changed the request, it is now version N" */
export function Banner({ text }: { text: string }) {
  const t = useTheme();
  return (
    <View style={[s.banner, { backgroundColor: t.optionSoft }]}>
      <Text style={[s.small, { color: t.accentText }]}>{text}</Text>
    </View>
  );
}

/** The background clone has a problem or the computer is off: one gray line, tap to retry if it can be retried */
export function TroubleLine({ text, onRetry, onLink }: { text: string; onRetry?: () => void; /** This phone is not connected to the computer yet: "Go connect" */ onLink?: () => void }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const body = <Text style={[s.small, { color: onRetry ? t.accentText : t.textSub }]}>{noOrphan(text)}</Text>;
  if (onLink)
    return (
      <View style={[s.trouble, { flexDirection: 'row', alignItems: 'center', gap: 8 }]}>
        <Text style={[s.small, { color: t.textSub, flex: 1 }]}>{noOrphan(text)}</Text>
        <Pressable accessibilityRole="button" accessibilityLabel={tr(K('goLink'))} onPress={onLink} hitSlop={8} style={({ pressed }) => ({ minHeight: 44, justifyContent: 'center', opacity: pressed ? 0.5 : 1 })}>
          <Text style={[s.small, { color: t.accentText, fontWeight: '600' }]}>{tr(K('goLink'))}</Text>
        </Pressable>
      </View>
    );
  return onRetry ? (
    <Pressable accessibilityRole="button" accessibilityLabel={text} onPress={onRetry} style={({ pressed }) => [s.trouble, { opacity: pressed ? 0.5 : 1 }]}>
      {body}
    </Pressable>
  ) : (
    <View style={s.trouble}>{body}</View>
  );
}

/** The glance the other side wrote: "{name} entrusted you · about 1 hour · wanted Monday", one sentence, and what to be most careful about */
export function Glance({ peer, line, oneLine, careful, onLong, flat }: { /** Placed inside another card: no white background or border of its own (the received-item card) */ flat?: boolean; peer: string; line: string; oneLine?: string; careful?: string; /** Long press: what the other side wrote can be copied or reported */ onLong?: () => void }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  return (
    <Pressable accessibilityRole="text" disabled={!onLong} onLongPress={onLong} accessibilityHint={onLong ? tr(K('longHint')) : undefined} style={[flat ? null : s.card, { backgroundColor: flat ? undefined : t.card, gap: 8 }]}>
      <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 8 }}>
        <Person account={peer} size={20} />
        <Text style={[s.small, { flex: 1, color: t.textSub }]}>{line}</Text>
      </View>
      {oneLine ? <Their text={oneLine} style={[s.body, { color: t.text }]} /> : null}
      {careful ? (
        <View style={{ gap: 2 }}>
          <Text style={[s.small, { color: t.textSub }]}>{tr(K('careful'))}</Text>
          <Their text={careful} style={[s.body, { color: t.text }]} />
        </View>
      ) : null}
    </Pressable>
  );
}

/** One small heading line: bold text on the left, gray text on the right */
export function Head({ title, right }: { title: string; right?: string }) {
  const t = useTheme();
  return (
    <View style={s.head}>
      <Text accessibilityRole="header" style={[s.headTitle, { color: t.text }]}>
        {title}
      </Text>
      {right ? (
        <Text numberOfLines={1} style={[s.headRight, { color: t.textSub }]}>
          {right}
        </Text>
      ) : null}
    </View>
  );
}

function Mark({ m, n }: { m: ItemView['mark']; n: number }) {
  const t = useTheme();
  if (m === 'num')
    return (
      <View style={[s.num, { backgroundColor: t.secondary }]}>
        <Text style={{ fontSize: 13, color: t.textSub, fontWeight: '600' }}>{n}</Text>
      </View>
    );
  if (m === 'done') return <Sym name="checkmark.circle.fill" else="checkDone" size={22} color={t.okMark} />;
  if (m === 'ask') return <Sym name="questionmark.circle.fill" else="info" size={22} color={t.accent} />;
  if (m === 'moved') return <Sym name="arrow.right.circle" else="arrowRight" size={22} weight="regular" color={t.textFaint} />;
  return <View style={[s.ring, { borderColor: t.chevron }]} />;
}

/** The "what counts as done" list: done ones can be opened to see where and how they were checked */
export function ItemList({ right, items, onOpen, onLong, pic, flat }: { /** Placed inside another card: the list is not wrapped in a white card */ flat?: boolean; /** The image handed in for this line: shown on the right */ pic?: (it: ItemView) => React.ReactNode; right: string; items: ItemView[]; onOpen?: (it: ItemView) => void; /** Long press: this line the other side wrote can be copied or reported */ onLong?: (it: ItemView) => void }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  if (!items.length) return null;
  return (
    <View style={{ gap: 8 }}>
      <Head title={tr(K('listHead'))} right={right} />
      <View style={flat ? null : [s.card, { backgroundColor: t.card, paddingVertical: 4 }]}>
        {items.map((it, i) => {
          const can = !!it.detail && !!onOpen;
          const label = [it.text, it.nice ? tr(K('nice')) : null, it.note?.text].filter(Boolean).join('，');
          return (
            <Pressable key={it.item_id} disabled={!can && !onLong} onPress={can ? () => onOpen?.(it) : undefined} onLongPress={onLong ? () => onLong(it) : undefined} accessibilityRole={can ? 'button' : 'text'} accessibilityLabel={label} style={({ pressed }) => [s.item, i > 0 ? { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: t.separator } : null, pressed && can ? { opacity: 0.6 } : null]}>
              <View style={s.markBox}>
                <Mark m={it.mark} n={it.n} />
              </View>
              <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                <Text style={[s.itemText, { color: it.mark === 'moved' ? t.textSub : t.text }]}>
                  <Their text={it.text} style={[s.itemText, { color: it.mark === 'moved' ? t.textSub : t.text }]} />
                  {it.nice ? <Text style={{ color: t.textSub }}>{`  ${[...tr(K('nice'))].join('\u2060')}`}</Text> : null}
                </Text>
                {it.note ? <Their text={it.note.text} wrap style={[s.small, { fontWeight: it.note.orange ? '600' : '400', color: it.note.orange ? t.accentText : t.textSub }]} /> : null}
              </View>
              {pic?.(it)}
              {can ? <Chevron /> : null}
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

/** Spots that do not match: one white card per spot, two sentences top and bottom ({name} wrote / what your clone saw in the project) */
export function Places({ p, name }: { p: NonNullable<InView['places']>; name: string }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const many = p.list.length > 1;
  return (
    <View style={{ gap: 8 }}>
      <Head title={p.head} right={p.right || undefined} />
      {p.list.map((x, i) => (
        <View key={i} style={[s.card, { backgroundColor: t.card, gap: 10 }]}>
          {many ? <Text style={[s.small, { color: t.textSub }]}>{i + 1}</Text> : null}
          <View style={{ gap: 2 }}>
            <Text style={[s.small, { color: t.textSub }]}>{tr(K('theirsWrote'), { name })}</Text>
            <Their text={x.theirs} style={[s.body, { color: t.text }]} />
          </View>
          {p.withMine && x.mine ? (
            <View style={{ gap: 2 }}>
              <Text style={[s.small, { color: t.textSub }]}>{tr(K('mineSaw'))}</Text>
              <Text style={[s.body, { color: t.text }]}>{noOrphan(x.mine)}</Text>
            </View>
          ) : null}
        </View>
      ))}
    </View>
  );
}

/** The line "what your clone asked" and the gray text "asked between clones, not in the chat..." */
export function Asked({ text, note }: { text?: string; note?: boolean }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  return (
    <View style={{ gap: 8 }}>
      {text ? (
        <View style={[s.card, { backgroundColor: t.card, gap: 2 }]}>
          <Text style={[s.small, { color: t.textSub }]}>{tr(K('cloneAsked'))}</Text>
          <Meant x={text} style={[s.body, { color: t.text }]} />
        </View>
      ) : null}
      {note ? <Text style={[s.small, { color: t.textSub, paddingHorizontal: 4 }]}>{tr(K('aiNote'))}</Text> : null}
    </View>
  );
}

/** The message drafted for you: "Change it" on the right, one white card below holding the message */
export function Words({ w, onEdit }: { w: NonNullable<InView['words']>; onEdit: () => void }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  return (
    <View style={{ gap: 8 }}>
      <View style={s.head}>
        <Text accessibilityRole="header" style={[s.headTitle, { color: t.text }]}>
          {w.head}
        </Text>
        <Pressable accessibilityRole="button" accessibilityLabel={tr(K('edit'))} disabled={w.busy} onPress={onEdit} hitSlop={10} style={s.headBtn}>
          <Text style={[s.headRight, { color: w.busy ? t.textSub : t.accentText, fontWeight: '600' }]}>{tr(K('edit'))}</Text>
        </Pressable>
      </View>
      <View style={[s.card, { backgroundColor: t.card }]}>
        {w.busy || w.text === null ? (
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
            <Spinner small />
            <Text style={[s.body, { color: t.textSub }]}>{tr(K('drafting'))}</Text>
          </View>
        ) : (
          <Meant sel x={addMeaning(w.text, w.meaning, tr as never)} style={[s.body, { color: t.text }]} />
        )}
      </View>
      <Text style={[s.small, { color: t.textSub, paddingHorizontal: 4 }]}>{w.note}</Text>
    </View>
  );
}

/** "Waiting on you" / "You decided": the other side's clone asked and my clone could not answer */
export function Decide({ name, open, done, looking, onOpen }: { name: string; open: Question[]; done: Question[]; looking: Record<string, string>; onOpen: (q: Question) => void }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const cover = useCover();
  const group = (qs: Question[], waiting: boolean) =>
    qs.length ? (
      <View style={{ gap: 8 }}>
        <Head title={waiting ? tr(K('decideHead')) : qs.every((q) => q.answer?.by === 'clone') ? tr(K('cloneAnswered')) : tr(K('decidedHead'))} right={tr(K('placesN'), { n: qs.length })} />
        <View style={[s.card, { backgroundColor: waiting ? t.optionSoft : t.card, paddingVertical: 4 }]}>
          {qs.map((q, i) => {
            const sub = waiting ? (looking[q.question_id] === 'looking' ? tr(K('lookingRow')) : tr(q.by === 'human' ? 'ask.theyAskedYou' : K('cloneAskedYou'), { name })) : (q.answer?.text ?? '');
            const said = cover(q.text);
            return (
              <Pressable key={q.question_id} disabled={!waiting} onPress={() => onOpen(q)} accessibilityRole={waiting ? 'button' : 'text'} accessibilityLabel={`${said}，${sub}`} style={({ pressed }) => [s.item, i > 0 ? { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: t.separator } : null, pressed ? { opacity: 0.6 } : null]}>
                <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                  <Their text={q.text} style={[s.itemText, { color: t.text }]} />
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                    {waiting && looking[q.question_id] === 'looking' ? <Spinner small /> : null}
                    <Text style={[s.small, { color: waiting ? t.accentText : t.textSub, flexShrink: 1 }]}>{sub}</Text>
                  </View>
                  {!waiting && q.answer?.by === 'clone' ? <Text style={[s.small, { color: t.accentText }]}>{tr(K('tentative'))}</Text> : null}
                </View>
                {waiting ? <Chevron /> : null}
              </Pressable>
            );
          })}
        </View>
      </View>
    ) : null;
  return (
    <>
      {group(open, true)}
      {group(done, false)}
    </>
  );
}

/** Three rows under the list: the task on the computer doing this item / the full brief / all exchanges; a row that is not connected cannot be tapped */
export function Links({ rows, flat }: { /** Placed inside another card: not wrapped in a white card */ flat?: boolean; rows: { key: string; title: string; value?: string; onPress?: () => void }[] }) {
  const t = useTheme();
  return (
    <View style={flat ? null : [s.card, { backgroundColor: t.card, paddingVertical: 0 }]}>
      {rows.map((r, i) => (
        <Pressable key={r.key} disabled={!r.onPress} onPress={r.onPress} accessibilityRole={r.onPress ? 'button' : 'text'} accessibilityLabel={[r.title, r.value].filter(Boolean).join('，')} style={({ pressed }) => [s.link, i > 0 ? { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: t.separator } : null, pressed && r.onPress ? { opacity: 0.6 } : null]}>
          <Text numberOfLines={1} style={[s.rowTitle, { color: t.text, flexShrink: 1 }]}>
            {r.title}
          </Text>
          <View style={{ flex: 1 }} />
          {r.value ? (
            <Text numberOfLines={1} style={[s.linkValue, { color: t.textSub }]}>
              {r.value}
            </Text>
          ) : null}
          {r.onPress ? <Chevron /> : null}
        </Pressable>
      ))}
    </View>
  );
}

/** One gray line */
export function Gray({ text, center }: { text: string; center?: boolean }) {
  const t = useTheme();
  return <Text style={[s.small, { color: t.textSub, paddingHorizontal: 4 }, center ? { textAlign: 'center' } : null]}>{text}</Text>;
}

/** The line above the button "Open in which project {project} >": the whole row is tappable, it pops the system menu listing the projects on my computer with the guessed one first; when nothing is chosen it says "Not chosen yet" */
export function ProjectLine({ name, options, onPick }: { name: string | null; options: string[]; onPick: (p: string) => void }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const title = tr(K('whereRow'));
  const value = name ?? tr(K('whereNone'));
  const items: MenuEntry[] = [...(name ? [name] : []), ...options.filter((x) => x !== name)].map((x) => ({ id: x, title: x, on: x === name }));
  const can = items.length > (name ? 1 : 0);
  const row = (
    <View style={[s.projectLine, { backgroundColor: t.card }]}>
      <Text numberOfLines={1} style={[s.rowTitle, { color: t.text, flexShrink: 0 }]}>{title}</Text>
      <Text numberOfLines={1} style={[s.linkValue, { flex: 1, maxWidth: undefined, textAlign: 'right', color: name ? t.textSub : t.accentText, fontWeight: name ? '400' : '600' }]}>{value}</Text>
      {can ? <Chevron /> : null}
    </View>
  );
  return can ? <MenuButton items={items} onPick={onPick} say={`${title}，${value}`}>{row}</MenuButton> : row;
}

/** Above Accept, "How to approve" (third item of the batch):
 * First time this person assigns work: one white row "How to approve  Auto (recommended) >", tapping pops a system menu with three choices, and a gray line below says it only asks this once;
 * Already chosen: just one small line "Same as last time: Auto · Change", tapping "Change" pops the same menu. The bottom gray line: the other side can see the conversation in the task window */
export function TakeModeLine({ name, mode, remembered, onPick }: { name: string; mode: TakeMode; remembered: boolean; onPick: (m: TakeMode) => void }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const label = (m: TakeMode) => tr(K(`takeMode.${m}`));
  const items: MenuEntry[] = TAKE_MODES.map((m) => ({ id: m, title: m === 'auto' ? tr(K('takeMode.autoPick')) : label(m), sub: tr(K(`takeMode.${m}Sub`)), on: m === mode }));
  const title = tr(K('takeMode.row'));
  const pick = (id: string) => onPick(id as TakeMode);
  return (
    <View style={{ gap: 6 }}>
      {remembered ? (
        <MenuButton items={items} onPick={pick} say={`${tr(K('takeMode.same'), { mode: label(mode) })}，${tr(K('takeMode.change'))}`}>
          <Text style={[s.small, { color: t.textSub, textAlign: 'center' }]}>
            {tr(K('takeMode.same'), { mode: label(mode) })}
            {' · '}
            <Text style={{ color: t.accentText, fontWeight: '600' }}>{tr(K('takeMode.change'))}</Text>
          </Text>
        </MenuButton>
      ) : (
        <>
          <MenuButton items={items} onPick={pick} say={`${title}，${mode === 'auto' ? tr(K('takeMode.autoPick')) : label(mode)}`}>
            <View style={[s.projectLine, { backgroundColor: t.card }]}>
              <Text numberOfLines={1} style={[s.rowTitle, { color: t.text, flexShrink: 0 }]}>{title}</Text>
              <Text numberOfLines={1} style={[s.linkValue, { flex: 1, maxWidth: undefined, textAlign: 'right', color: t.textSub }]}>{mode === 'auto' ? tr(K('takeMode.autoPick')) : label(mode)}</Text>
              <Chevron />
            </View>
          </MenuButton>
          <Text style={[s.small, { color: t.textSub, paddingHorizontal: 4 }]}>{tr(K('takeMode.once'), { name })}</Text>
        </>
      )}
      <Text style={[s.small, { color: t.textSub, paddingHorizontal: 4, textAlign: remembered ? 'center' : 'left' }]}>{tr(K('takeMode.seen'), { name })}</Text>
    </View>
  );
}

/**
 * The Accept screen: which project to start in (same as the new-task page, not a bottom card). The same transparent glass capsule as the new-task and entrust pages, "In netbee v",
 * tapping brings the system menu: the one named in the brief comes first and is labeled "Named in the brief", then the projects on my computer, and at the bottom "Let the clone look, then decide". A gray line below says why it was chosen this way.
 */
export const FIND_SELF = '-find';
export function WherePill({ where, guess, hint, projects, onPick }: { where: string | null; guess: string | null; hint: string | null; projects: string[]; onPick: (id: string) => void }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const menu: MenuEntry[] = [
    ...(guess ? [{ inline: true, children: [{ id: guess, title: guess, sub: tr(K('startSuggested')), on: where === guess }] }] : []),
    { inline: true, children: projects.filter((x) => x !== guess).map((x) => ({ id: x, title: x, on: where === x })) },
    { inline: true, children: [{ id: FIND_SELF, title: tr(K('startFind')), sub: tr(K('startFindSub')), on: where === null }] },
  ];
  const why = where === null ? tr(K('startFindSub')) : where === guess && hint ? tr(K('startWhy'), { project: hint }) : null;
  return (
    <View style={{ alignItems: 'center', gap: 8, paddingVertical: 4 }}>
      <Text style={{ color: t.textSub, fontSize: 15 }}>{tr('newtask.panel.project')}</Text>
      <MenuButton feel="pick" items={menu} title={tr('newtask.panel.project')} say={`${tr('newtask.panel.project')} ${where ?? tr(K('startFind'))}`} onPick={onPick}>
        <View style={s.where}>
          <Glass corner={23} />
          <Text numberOfLines={1} style={{ color: t.text, fontSize: 17, fontWeight: '600', flexShrink: 1 }}>{where ?? tr(K('startFind'))}</Text>
          <Sym name="chevron.up.chevron.down" else="chevronDownSmall" size={12} color={t.textSub} />
        </View>
      </MenuButton>
      {why ? <Text style={[s.small, { color: t.textSub, textAlign: 'center' }]}>{noOrphan(why)}</Text> : null}
    </View>
  );
}

/**
 * The Accept screen: mode, the small glass capsule at the bottom of the new-task page (most people do not care much: it follows what is remembered for this person, Auto if none); tapping brings the system menu.
 * Names and descriptions follow the official modes of the new-task page (Auto / Accept edits / Manual), listing only the three usable for this item, while what is remembered is still this person's approval (auto / edits / ask).
 */
const OFFICIAL: Record<TakeMode, string> = { auto: 'auto', edits: 'acceptEdits', ask: 'default' };
export function ModePill({ name, mode, onPick }: { name: string; mode: TakeMode; onPick: (m: TakeMode) => void }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const items: MenuEntry[] = TAKE_MODES.map((m) => ({ id: m, title: tr(`mode.${OFFICIAL[m]}`), sub: tr(`mode.${OFFICIAL[m]}Desc`), on: m === mode }));
  return (
    <View style={{ flexDirection: 'row' }}>
      <MenuButton feel="pick" items={items} title={tr(K('startMode'), { name })} say={`${tr('mode.title')} ${tr(`mode.${OFFICIAL[mode]}`)}`} onPick={(id) => onPick(id as TakeMode)}>
        <View style={s.set}>
          <Glass corner={SET_H / 2} />
          <Text style={{ color: t.text, fontSize: 14, fontWeight: '600' }}>{tr(`mode.${OFFICIAL[mode]}`)}</Text>
          <Sym name="chevron.down" else="chevronDownSmall" size={10} color={t.textSub} />
        </View>
      </MenuButton>
    </View>
  );
}

/** The circle or box before an option: the same kind as the "Answer a few questions" card (DecisionCard) */
export function Tick({ on, many }: { on: boolean; many?: boolean }) {
  const t = useTheme();
  return many ? (
    <Sym name={on ? 'checkmark.square.fill' : 'square'} else={on ? 'pickManyOn' : 'pickMany'} size={21} weight="regular" color={on ? t.accentText : t.textSub} />
  ) : (
    <Sym name={on ? 'checkmark.circle.fill' : 'circle'} else={on ? 'pickOneOn' : 'pickOne'} size={21} weight="regular" color={on ? t.accentText : t.textSub} />
  );
}

/** The white card for choosing a project to start in: one project per row (circle on the left, project name, one line below saying which computer it is on), and a last row "Other projects" */
/** The selected one is identified by key: projects with the same name carry an id and are told apart by id; those without are told apart by name */
export const pickKey = (o: { name: string; id?: string }) => o.id ?? o.name;
export function PickCard({ options, chosen, others, onChoose, onOther, go }: { /** "Start in {project}": below the options, in the same card */ go: React.ReactNode; options: { name: string; device?: string; folder?: string; id?: string }[]; chosen: string | null; others: MenuEntry[]; onChoose: (key: string) => void; onOther: (id: string) => void }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  return (
    <View style={[s.card, { backgroundColor: t.card, gap: 6 }]}>
      <Text accessibilityRole="header" style={[s.headTitle, { color: t.text, paddingBottom: 4 }]}>
        {tr(K('whereQ'))}
      </Text>
      {options.map((o) => {
        const on = pickKey(o) === chosen;
        const sub = [o.folder ? tr(K('inFolder'), { folder: o.folder }) : null, o.device ? tr(K('onPc'), { pc: o.device }) : null].filter(Boolean).join(' · ');
        return (
          <Pressable key={`${pickKey(o)}|${o.device ?? ''}`} onPress={() => onChoose(pickKey(o))} accessibilityRole="radio" accessibilityState={{ selected: on, checked: on }} accessibilityLabel={sub ? `${o.name}，${sub}` : o.name} style={[s.option, tone(t, on ? 2 : 3)]}>
            <Tick on={on} />
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text numberOfLines={1} style={[s.rowTitle, { color: on ? toneText(t, 2) : t.text, fontWeight: '600' }]}>
                {o.name}
              </Text>
              {sub ? <Text style={[s.small, { color: t.textSub }]}>{sub}</Text> : null}
            </View>
          </Pressable>
        );
      })}
      <MenuButton items={others} onPick={onOther} say={tr(K('otherProject'))} style={[s.option, tone(t, 3)]}>
        {/* The menu button wraps one more layer inside: lay it out horizontally again, otherwise the circle ends up above the text */}
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
          <Tick on={false} />
          <Text style={[s.rowTitle, { color: t.text, fontWeight: '600' }]}>{tr(K('otherProject'))}</Text>
        </View>
      </MenuButton>
      <View style={{ paddingTop: 6, paddingBottom: 4 }}>{go}</View>
    </View>
  );
}

/** Bottom buttons: one or two per row, the main one a solid orange */
export function Buttons({ rows, onAct, busy }: { rows: Btn[][]; onAct: (b: Btn) => void; busy?: string | null }) {
  return (
    <View style={{ gap: 10 }}>
      {rows.map((row, i) => (
        <View key={i} style={{ flexDirection: 'row', gap: 10 }}>
          {row.map((b) => (
            <PillButton key={b.act} label={b.label} kind={b.primary ? 'primary' : 'secondary'} danger={b.danger} status={busy === b.act ? 'busy' : undefined} onPress={() => onAct(b)} style={{ flex: 1, minHeight: 48 }} feel={b.primary ? 'done' : undefined} />
          ))}
        </View>
      ))}
    </View>
  );
}

const SET_H = 34; // Same as the row at the bottom of the new-task page
const s = StyleSheet.create({
  where: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 46, borderRadius: 23, paddingLeft: 20, paddingRight: 16, maxWidth: 320 },
  set: { flexDirection: 'row', alignItems: 'center', gap: 5, height: SET_H, paddingHorizontal: 14, borderRadius: SET_H / 2, borderCurve: 'continuous' },
  block: { borderRadius: 24, borderCurve: 'continuous', paddingHorizontal: 18, paddingVertical: 14, gap: 6 },
  blockHead: { flexDirection: 'row', alignItems: 'flex-start', gap: 8 },
  dot: { width: 8, height: 8, borderRadius: 4, marginTop: 7 },
  blockTitle: { flex: 1, fontSize: 16, lineHeight: 22, fontWeight: '600' },
  body: { fontSize: 17, lineHeight: 26 },
  small: { fontSize: 14, lineHeight: 19 },
  banner: { borderRadius: 14, borderCurve: 'continuous', paddingHorizontal: 14, paddingVertical: 10 },
  trouble: { minHeight: 44, justifyContent: 'center', paddingHorizontal: 4 },
  card: { borderRadius: 24, borderCurve: 'continuous', paddingHorizontal: 18, paddingVertical: 14 },
  head: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 4, minHeight: 24 },
  headTitle: { flexShrink: 1, fontSize: 17, lineHeight: 22, fontWeight: '600' },
  headRight: { marginLeft: 'auto', fontSize: 15, lineHeight: 20, flexShrink: 1 },
  headBtn: { marginLeft: 'auto', minHeight: 44, minWidth: 44, alignItems: 'flex-end', justifyContent: 'center' },
  item: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 52, paddingVertical: 14 },
  markBox: { width: 24, alignItems: 'center', alignSelf: 'flex-start', paddingTop: 1 },
  num: { width: 22, height: 22, borderRadius: 11, alignItems: 'center', justifyContent: 'center' },
  ring: { width: 20, height: 20, borderRadius: 10, borderWidth: 1.5 },
  itemText: { fontSize: 17, lineHeight: 23 },
  rowTitle: { fontSize: 17, lineHeight: 22 },
  link: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 50 },
  linkValue: { fontSize: 15, lineHeight: 20, maxWidth: '55%' },
  spinoff: { flexDirection: 'row', alignItems: 'center', gap: 10, borderRadius: 16, borderCurve: 'continuous', paddingHorizontal: 12, paddingVertical: 8, minHeight: 52, marginTop: 4 },
  projectLine: { flexDirection: 'row', alignItems: 'center', gap: 10, borderRadius: 24, borderCurve: 'continuous', paddingHorizontal: 18, minHeight: 50 },
  withRing: { flexDirection: 'row', alignItems: 'center', gap: 14 },
  option: { flexDirection: 'row', alignItems: 'center', gap: 12, borderRadius: 16, borderCurve: 'continuous', paddingHorizontal: 14, paddingVertical: 10, minHeight: 52 },
  measure: { position: 'absolute', left: 0, right: 0, opacity: 0 },
});
