// Rows on Home: the top usage row, section heads, the unified row, the "needs you" card (expands in place), the "doing" row.
// Solid bright orange is only for the primary button of the thing waiting for you; merge, publish, start are transparent glass with black text; the "+ New task" at the top is also orange. Rows have no leading icon (it would clutter; the section head and second line already say which kind); only "doing" rows have a thin ring showing how far along.
// Layout follows the iPhone's own apps (don't treat it as a web page): read top to bottom like system notifications:
// which project (one color per project) plus time, what the thing is, and its state now; cards are layered by background color, no shadow or stroke; a press gives a background tint and a haptic, and a long-press gives a system menu.
import { BigButton, Option } from '../../ui/buttons';
import { useNavigation } from '@react-navigation/native';
import React, { memo, useEffect, useRef, useState } from 'react';
import { Animated, Easing, Platform, Pressable, StyleSheet, Text, View, type ViewStyle } from 'react-native';
import Svg, { Circle, Defs, LinearGradient, Stop } from 'react-native-svg';
import { useTranslation } from 'react-i18next';
import { useScheme, useTheme } from '../../theme/ThemeProvider';
import type { Palette } from '../../theme/tokens';
import { connStep } from '../../ui/Conn';
import { DiffBlock } from '../../ui/Diff';
import { fit } from '../../ui/fit.ts';
import { flat, noOrphan, shortProject, shortWhen } from '../../ui/fmt.ts';
import { useStarted } from '../../sync/store.ts';
import { animateNextLayout, MONO, Shake, Spinner, useReduceMotion } from '../../ui/kit';
import { Btn } from '../../ui/btn';
import { Drop, porcelain, well } from '../../ui/gel';
import { RowMenu, Sym } from '../../ui/native';
import { Copyable, copyNow } from '../../ui/Copyable';
import type { Feel } from '../../ui/feel.ts';
import type { MenuItem } from '../../ui/native/menuView';
import { answerLabel } from '../../decisions/answer.ts';
import type { SyncView } from '../../sync/store.ts';
import type { ComputerView } from '../../sync/multi.ts';
import type { DoingRow, Mark } from '../tasks/model.ts';
import { splitAround, type SplitFrom } from '../tasks/split.ts';
import type { Task } from '../../sync/ledger.ts';
import { useAnswering } from './useAnswering.ts';
import { formatTokens, ringColor } from './quotaLook.ts';
import { glanceUsd } from '../me/usageModel.ts';
import { cardCopyText, hhmm, needOfView, quotaView, type CardView, type ExplainView, type QuotaView } from './model.ts';
import { dialArc, runLine, splitAsk, splitRec } from './home.ts';

// ---------- Top row: whether the PC is online, today's spend, two quotas, "+" ----------
// Layout:
// The online dot, "Today $663", "◯ 5 hours", "◯ 7 days" are laid out left-aligned from left to right with equal gaps; on the right an Apple-style 44-point transparent glass round button with an orange plus.
// Except for the "+", tapping anywhere in this row goes to usage. When a quota is used up only that ring is drawn as a full red circle, without writing when it resets.
// Tried and dropped: double rings plus "Usage", gray and white pills (like the Dynamic Island), three cells with the name on top and number below, a Dynamic Island that grows to both sides (that one can't be tapped), tapping to pop up an explanation.

/** Tap to go to "Usage" (except "+", which goes to the new task page). While still connecting it says how far along it is; with several PCs connected, one row per PC with the name in front.
 *  pill: show draws the "+"; space leaves the same width empty on the right of the rows below. labelW: with several PCs the name cell has the same width (by the longest name) so the rest lines up. */
export const UsageBar = memo(function UsageBar({ c, link, hush, label, labelW, now, pill, onPress }: { c: ComputerView; link: SyncView['link']; /** The first 3 seconds of connecting: shows the quota row as usual, without "Connecting" */ hush?: boolean; label?: string; labelW?: number; now: number; pill: 'show' | 'space'; onPress: () => void }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  // Based on how wide this row itself is (on iPad two-column, Home is in a 380-wide left column, so the screen width can't be used)
  const [width, setWidth] = useState(0);
  const weekdays = tr('pane.weekdays').split(',');
  const day = (d: Date) => weekdays[d.getDay()] ?? '';
  // Already known to be offline (it was offline before the app was last closed, or just determined): the gray dot stays, not replaced by "Connecting"
  const off = !c.online && !c.connecting;
  const step = off ? null : connStep({ link, connecting: !!c.connecting, online: c.online, loaded: c.loaded, hush }, tr);
  // During the few seconds of connecting, the dot follows last time's look (online last time = green); one never heard from is drawn gray and isn't claimed online first (it used to draw green for the first 3 seconds regardless)
  const offline = off || (!step && !c.online && !c.lastSeen);
  const comp = c.computer;
  const q5 = quotaView(comp?.quota.h5, now, day, tr('pane.tomorrow'));
  const q7 = quotaView(comp?.quota.d7, now, day, tr('pane.tomorrow'));
  const none = q5.level === 'none' && q7.level === 'none';
  // Today's spend: write the amount if there is one, otherwise write usage; the top is narrow, so tens of thousands are written "$12.3K"
  const money = typeof comp?.today_usd === 'number' ? glanceUsd(comp.today_usd, true) : comp?.today_tokens != null ? formatTokens(comp.today_tokens) : null;
  // Screen reader reads the full name ("5-hour quota", "Weekly quota") and the percentage
  const say = [label, step ?? (offline ? tr('pane.lastOnline', { time: hhmm(c.lastSeen) }) : tr('pane.computerOnline')), money, `${tr('pane.quota5h')} ${tr('fmt.pct', { n: q5.used ?? '—' })}`, `${tr('pane.quota7d')} ${tr('fmt.pct', { n: q7.used ?? '—' })}`].filter(Boolean).join('，');
  // On a narrow iPhone (375 points) tighten the spacing a bit so the row still fits.
  // With several PCs connected each row gets a name in front: items 8 points apart, quota name size 13, no "Today" before the amount; when tight, shrink the PC name first and never truncate the quota name (measured at 375 wide with three made-up PCs)
  const multi = !!label;
  const gap = multi ? 8 : width > 0 && width < 390 ? 12 : 18;
  const nameStyle = [styles.glanceName, multi ? styles.glanceNameSmall : null, { color: t.textSub }];
  return (
    <View style={styles.usage} onLayout={(e) => setWidth(e.nativeEvent.layout.width)}>
      <Pressable accessibilityRole="button" accessibilityLabel={say} onPress={onPress} hitSlop={{ top: 6, bottom: 6 }} style={({ pressed }) => [styles.glance, { gap, opacity: pressed ? 0.5 : 1 }]}>
        {/* Online dot: color and size as in the production version; 13 points further right than before */}
        {step ? <Spinner small color={t.accent} /> : <View style={[styles.halo, styles.glanceDot, { backgroundColor: offline ? 'transparent' : t.okBg }]}><View style={[styles.dot, { backgroundColor: offline ? t.gray : t.green }]} /></View>}
        {label ? <Text numberOfLines={1} style={[styles.small, styles.usageLabel, { color: t.textSub }, labelW ? { flexBasis: labelW } : null]}>{label}</Text> : null}
        {step ? (
          <Text numberOfLines={1} style={[styles.small, { color: t.textSub, flexShrink: 1 }]}>{step}</Text>
        ) : (
          <>
            {money ? (
              <View style={styles.glanceItem}>
                {multi ? null : <Text numberOfLines={1} style={nameStyle}>{tr('usage.today')}</Text>}
                <Text numberOfLines={1} style={[styles.glanceMoney, { color: t.text }]}>{money}</Text>
              </View>
            ) : null}
            {none ? (
              <Text numberOfLines={1} style={[styles.small, { color: t.textSub, flexShrink: 1 }]}>{tr('pane.noQuota')}</Text>
            ) : (
              <>
                <View style={styles.glanceItem}>
                  <QuotaRing q={q5} dim={offline} />
                  <Text numberOfLines={1} style={nameStyle}>{tr('home.q5Name')}</Text>
                </View>
                <View style={styles.glanceItem}>
                  <QuotaRing q={q7} dim={offline} />
                  <Text numberOfLines={1} style={nameStyle}>{tr('home.q7Name')}</Text>
                </View>
              </>
            )}
          </>
        )}
      </Pressable>
      {pill === 'show' ? <NewTaskRound /> : <View style={styles.roundSpace} />}
    </View>
  );
});

/** One ring per quota: the base ring a shade lighter gray (so the undrawn part is visible too), the used part going clockwise from 12 o'clock; green when plenty, yellow with under 20% left, a full red ring when used up (as before) */
function QuotaRing({ q, dim }: { q: QuotaView; dim: boolean }) {
  const t = useTheme();
  const dark = useScheme() === 'dark';
  const track = dark ? '#3A3A3C' : '#E2DDD5';
  const s = 20, w = 3, c = s / 2, r = (s - w) / 2, len = 2 * Math.PI * r;
  const part = q.level === 'out' ? 1 : q.used == null ? 0 : Math.min(1, Math.max(q.used > 0 ? 0.06 : 0, q.used / 100));
  return (
    <Svg width={s} height={s}>
      <Circle cx={c} cy={c} r={r} stroke={track} strokeWidth={w} fill="none" />
      {part > 0 ? <Circle cx={c} cy={c} r={r} stroke={ringColor(t, q, dim)} strokeWidth={w} fill="none" strokeLinecap="round" strokeDasharray={`${part * len} ${len}`} transform={`rotate(-90 ${c} ${c})`} /> : null}
    </Svg>
  );
}

/**
 * "+": only at the top right of Home, tapping goes to the new task page.
 * Like the top of Apple's system apps (see Calendar, Contacts): a 44-point transparent glass round button, the system plus, no tinted background;
 * the plus uses our orange; 6 points further from the right edge than the system, aligned with the right of the cards below.
 */
function NewTaskRound() {
  const navigation = useNavigation<any>();
  const { t: tr } = useTranslation();
  const t = useTheme();
  return <Btn kind="clear" size="small" height={ROUND} say={tr('pane.newTask')} icon={() => <Sym name="plus" else="plus" size={20} weight="medium" color={t.accent} />} onPress={() => navigation.navigate('NewTask')} hitSlop={4} style={styles.roundBtn} />;
}
const ROUND = 44;

/**
 * The row always at the top: sits against the system time and battery, like the status bar with one more row, with no card and no glass
 * (it is a status strip, an info strip, and shouldn't be a card). Content fades out as it scrolls under it, so text doesn't overlap.
 */
// 44: the same height as Apple's top buttons (it used to be 34)
export const DOCK_H = 44;
const FADE = 14;
export function UsageDock({ top, rows, children }: { top: number; rows: number; children: React.ReactNode }) {
  const t = useTheme();
  const h = top + DOCK_H * rows;
  return (
    <View pointerEvents="box-none" style={styles.dockWrap}>
      <View pointerEvents="none" style={[styles.fade, { height: h + FADE, experimental_backgroundImage: `linear-gradient(180deg, ${t.grouped} 0%, ${t.grouped} ${Math.round((h / (h + FADE)) * 100)}%, ${t.grouped}00 100%)` }]} />
      <View style={{ marginTop: top }}>{children}</View>
    </View>
  );
}

// ---------- Section heads, the unified row ----------

/** Section title: one size larger than the text in the cards (it used to be size 15 gray, smaller than the content). No count, since it can be counted at a glance */
export function Head({ title, right, onRight, onTop, first, action, top }: { title: string; right?: string; onRight?: () => void; onTop?: (y: number) => void; /** The topmost on the page: no space above it */ first?: boolean; /** Home: how much extra space above, decided in one place by homeTops in home.ts */ top?: number; /** A button to the right of the title (the Today page's "Rethink") */ action?: React.ReactNode }) {
  const t = useTheme();
  return (
    <View style={[styles.head, top !== undefined ? { marginTop: top } : first ? { marginTop: 6 } : null]} accessibilityRole="header" onLayout={onTop && ((e) => onTop(e.nativeEvent.layout.y))}>
      <Text style={[styles.headText, { color: t.text }]}>{title}</Text>
      {action ? <View style={styles.headRight}>{action}</View> : null}
      {right ? (
        // When a button already sits to the right of the title ("Mark all as seen" for "new results"), "All" follows right behind it, not one at each end
        <Pressable accessibilityRole="button" onPress={onRight} hitSlop={12} style={({ pressed }) => [styles.headRight, action ? { marginLeft: 6 } : null, { opacity: pressed ? 0.4 : 1 }]}>
          <Text style={{ color: t.textSub, fontSize: 15 }}>{right}</Text>
          <Sym name="chevron.right" else="chevronRight" size={11} color={t.textSub} />
        </Pressable>
      ) : null}
    </View>
  );
}

/** One line of small text "Handle later N" under the ones waiting for you, tap to expand beneath it (it used to be to the right of "needs you", competing for attention with what needs you) */
export function LaterBar({ text, open, onPress, go, alone }: { text: string; open: boolean; onPress: () => void; /** Tapping goes to another page, not expanding below */ go?: boolean; /** No cards waiting for you above, only this row left: a bit shorter; spacing to the next section is decided by homeTops in home.ts */ alone?: boolean }) {
  const t = useTheme();
  return (
    <Pressable accessibilityRole="button" accessibilityState={go ? undefined : { expanded: open }} onPress={() => onPress()} hitSlop={{ top: 4, bottom: 4 }} style={({ pressed }) => [styles.later, alone ? styles.laterAlone : null, { opacity: pressed ? 0.4 : 1 }]}>
      <Text style={{ color: t.textSub, fontSize: 15, fontWeight: '500' }}>{text}</Text>
      <Sym name={go ? 'chevron.right' : open ? 'chevron.up' : 'chevron.down'} else={go ? 'chevronRight' : open ? 'chevronUp' : 'chevronDownSmall'} size={11} color={t.textSub} />
    </Pressable>
  );
}

/**
 * The small status dot, right in front of the status line's text and the same color as the text ("● Running";
 * it used to be at the top-right of the card right of the time, far from the text, with a gray dot and green text, which was confusing).
 * Running pulses gently (doesn't move when the system has "Reduce Motion" on, the PC is offline, or it has been unresponsive a long time); needs you and new results don't move. color: the color of that line's text.
 */
export const StatusDot = memo(function StatusDot({ mark, color: tint }: { mark?: Mark | null; color?: string }) {
  const t = useTheme();
  const still = useReduceMotion();
  const v = useRef(new Animated.Value(1)).current;
  const pulse = mark === 'run' && !still;
  useEffect(() => {
    if (!pulse) return void v.setValue(1);
    const step = (to: number) => Animated.timing(v, { toValue: to, duration: 800, easing: Easing.inOut(Easing.quad), useNativeDriver: true });
    const loop = Animated.loop(Animated.sequence([step(0.3), step(1)]));
    loop.start();
    return () => loop.stop();
  }, [pulse, v]);
  if (!mark) return null;
  const color = tint ?? (mark === 'need' ? t.accentText : mark === 'fresh' ? t.blueFg : mark === 'fail' ? t.redText : mark === 'run' ? t.greenText : t.textSub);
  return <Animated.View pointerEvents="none" style={[styles.mark, { backgroundColor: color, opacity: v }]} />;
});

/** A status line's text with a dot in front: the dot is aligned to the first line's middle; with no dot there is only text, with no space left in front. */
function Led({ mark, color, children }: { mark?: Mark | null; color: string; children: React.ReactNode }) {
  if (!mark) return <>{children}</>;
  return (
    <View style={styles.led}>
      <View style={styles.markLine}><StatusDot mark={mark} color={color} /></View>
      <View style={{ flex: 1, minWidth: 0 }}>{children}</View>
    </View>
  );
}

/** Statuses in the list that are only text with no color given to it (ignored, split off): the dot follows what color the status text should be. Same as the task page: needs you amber, new result blue, unresponsive for a long time red, running green */
export const markTone = (t: Palette, mark?: Mark | null): string | undefined => (mark === 'need' ? t.accentText : mark === 'fresh' ? t.blueFg : mark === 'quiet' || mark === 'fail' ? t.redText : mark === 'run' ? t.greenText : undefined);

const ROW_R = 24;
export const rowCard = (t: Palette) => ({ ...porcelain(t.bg === '#000000'), borderRadius: ROW_R, borderCurve: 'continuous' as const });

/** Project name: its own line, size 15 gray and not bold, the same kind of text as the project and model on the "tasks in the last 7 days" page (it used to be dark gray bold, a notch heavier than the description). Colored text and colored little balls were both tried and rejected. pc: when 2+ PCs are connected, which PC this is on. */
function Project({ name, pc }: { name?: string | null; pc?: string }) {
  const t = useTheme();
  return <Text key={`${name}${pc}`} {...fit(15, 13)} style={[styles.project, { color: t.textSub }]}>{[shortProject(name), pc].filter(Boolean).join('  ')}</Text>;
}

/** The description line. tag: which kind this is ("Window asks you", "Will delete things"), in a darker shade at the very front */
function Sub({ tag, tagColor, text, color, lines = 1, mark }: { tag?: string; tagColor?: string; text?: string; color?: string; lines?: number; /** The status dot is drawn at the very front of this line */ mark?: Mark | null }) {
  const t = useTheme();
  if (!tag && !text) return null;
  return (
    // The dot is the same color as the text that leads this line
    <Led mark={mark} color={tag ? (tagColor ?? t.textBody) : (color ?? t.textSub)}>
      <Text numberOfLines={lines} lineBreakStrategyIOS="standard" style={[styles.sub, { color: color ?? t.textSub }]}>
        {tag ? <Text style={{ color: tagColor ?? t.textBody, fontWeight: tagColor ? '600' : '500' }}>{tag}</Text> : null}
        {tag && text ? '  ' : null}
        {text}
      </Text>
    </Led>
  );
}

/**
 * The unified row, read top to bottom like system notifications: which project (how long ago on the right) -> what the thing is -> its state now.
 * dial: the big ring on the left of "doing". action: the button on the right, taking the height of the first two lines, with the description line still spanning the full width; tapping it does the thing, tapping elsewhere opens. menu: the long-press system menu.
 */
type RowProps = { project?: string | null; pc?: string; title: string; time?: string; /** Pinned: a faint little pin to the left of the time (visible in any ordering that it is pinned) */ pinned?: boolean; /** Status dot: drawn at the very front of the status line's text (in front of the "Running" row if there is one, otherwise in front of the third line), same color as the text; null or not given: no dot, and no space left */ mark?: Mark | null; dial?: React.ReactNode; tag?: string; sub?: string; subColor?: string; subLines?: number; action?: React.ReactNode; onPress: () => void; label?: string; expands?: boolean; menu?: MenuItem[]; onMenu?: (id: string) => void; tagColor?: string; /** The bottom line (task page: model, usage, spend) */ foot?: React.ReactNode; /** A "doing" card: below the description a separate row with a small green circle plus green text ("Thinking about the next step") */ beat?: string; /** iPad two-column: it is open on the right now */ selected?: boolean; /** How to draw the title (highlights the matched text when searching) */ draw?: (text: string, style: any, lines: number) => React.ReactNode; /** Split off: a line under the task name "Split from 'X'"; it takes no tap of its own, tapping it is the same as tapping elsewhere on the card */ from?: SplitFrom;};
/** A long press belongs to the system menu: give Pressable an empty long press so releasing no longer counts as a tap */
const nothing = () => {};
export function Row({ project, pc, title, time, pinned, mark, dial, tag, sub, subColor, subLines = 1, action, onPress, label, expands, menu, onMenu, tagColor, foot, beat, selected, draw, from }: RowProps) {
  const t = useTheme();
  // Which line the dot is drawn on: in front of the "Running" row (green text) if there is one, otherwise in front of the third line (status text); if neither, not drawn
  const onBeat = !!mark && !!beat;
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={expands ? { expanded: false } : undefined} onPress={onPress} onLongPress={menu ? nothing : undefined} delayLongPress={400} style={({ pressed }) => [rowCard(t), styles.row, pressed || selected ? { backgroundColor: t.secondary } : null]}>
      {menu && onMenu ? <RowMenu items={menu} corner={ROW_R} onPick={onMenu} /> : null}
      {/* Text takes no touches: taps and long presses land on this row (the system menu layer underneath), and only the button on the right takes its own */}
      {dial ? <View pointerEvents="none">{dial}</View> : null}
      <View pointerEvents="box-none" style={styles.mid}>
        <View pointerEvents="box-none" style={styles.head2}>
          <View pointerEvents="none" style={styles.mid}>
            {project || pc ? (
              <View style={styles.top}>
                <View style={{ flex: 1 }}><Project name={project} pc={pc} /></View>
                {pinned && Platform.OS === 'ios' ? <View style={styles.pin}><Sym name="pin.fill" else="chevronUp" size={10} color={t.textFaint} /></View> : null}
                {/* The time goes to the card's far right, on the same vertical line as the amount in the bottom row (no space is left on the right for a dot anymore) */}
                {time ? <Text style={[styles.time, { color: t.textSub }]}>{time}</Text> : null}
              </View>
            ) : null}
            {/* A narrower segment where there is a button on the right, one more line */}
            {draw ? draw(title, [styles.title, { color: t.text }], action ? 3 : 2) : <Text numberOfLines={action ? 3 : 2} lineBreakStrategyIOS="standard" style={[styles.title, { color: t.text }]}>{noOrphan(title)}</Text>}
          </View>
          {action}
        </View>
        {from?.by || from?.name ? <SplitLine from={from} /> : null}
        {/* When there is no project-name row (inside a project, ignored ones), the start time goes to the right of this row and doesn't take a row of its own */}
        {tag || sub || (time && !project && !pc) ? (
          // This row takes no tap of its own: tapping it is the same as tapping elsewhere on the card and goes to the conversation page
          <View pointerEvents="none" style={styles.subRow}>
            <View style={{ flex: 1 }}><Sub tag={tag} tagColor={tagColor} text={sub} color={subColor} lines={subLines} mark={onBeat ? null : mark} /></View>
            {time && !project && !pc ? <Text style={[styles.time, { color: t.textSub, lineHeight: 20 }]}>{time}</Text> : null}
          </View>
        ) : null}
        {beat ? <Beat text={beat} mark={onBeat ? mark : null} /> : null}
        {from?.kids?.running ? <KidsLine from={from} /> : null}
        {foot ? <View pointerEvents="none">{foot}</View> : null}
      </View>
    </Pressable>
  );
}

/**
 * What it is doing right now: green text "Running" or "Running  command", without seconds.
 * A green dot that pulses in front (right against these words, same color as the text; it used to be gray at the card's top right), the only moving thing on a card.
 */
function Beat({ text, mark }: { text: string; mark?: Mark | null }) {
  const t = useTheme();
  return (
    <View pointerEvents="none" style={styles.beat} accessible accessibilityLabel={text}>
      {mark ? <View style={styles.ledDot}><StatusDot mark={mark} color={t.greenText} /></View> : null}
      <Text numberOfLines={1} style={[styles.beatText, { color: t.greenText }]}>{flat(text)}</Text>
    </View>
  );
}

/**
 * The split-off one: a line under the task name "↳ Split from '{parent}'". If the parent's name is too long only the name is truncated, to one line with an ellipsis, and the surrounding words aren't lost.
 * A system curved little arrow in front, the parent's name bold in body black, and the other words in the same tone as the project-name row (t.textBody)
 * (the whole row used to be non-bold t.textBody with no icon, which was hard to read).
 * It takes no tap of its own and the screen reader doesn't announce a link; tapping it is the same as tapping elsewhere on the card and goes to this card itself
 * (it used to be the faintest gray t.textSub and tapping this row went to the parent; but what people want to see is this window in the card).
 */
export function SplitLine({ from }: { from: SplitFrom }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  // Opened by someone else's handoff: "X handed this off", the same kind of small text, with no frame
  if (from.by) {
    const by = <Text numberOfLines={1} style={[styles.splitText, { color: t.textBody, flexShrink: 1 }]}>{tr('split.by', { name: from.by })}</Text>;
    return from.name ? <>{by}<SplitLine from={{ name: from.name }} /></> : by;
  }
  if (!from.name) return null;
  const { before, after } = splitAround((name) => tr('split.from', { name }));
  const color = { color: t.textBody };
  return (
    <View pointerEvents="none" style={styles.split}>
      <View style={styles.splitIcon}><Sym name="arrow.turn.down.right" else="chevronRight" size={12} weight="semibold" color={t.textBody} /></View>
      {before ? <Text style={[styles.splitText, color]}>{before}</Text> : null}
      <Text numberOfLines={1} style={[styles.splitText, styles.splitName, { color: t.text, flexShrink: 1 }]}>{from.name}</Text>
      {after ? <Text style={[styles.splitText, color]}>{after}</Text> : null}
    </View>
  );
}

/**
 * The parent's own card: the bottom row "↳ N split off, all running" or "N split off, M running"
 * (wording follows the official sidebar's "Running", and doesn't say what people haven't done). Split-off ones that are no longer running collapse this row (the "N split off from here" under "···" still lists them).
 * Same look as "Split from 'X'", with no tap of its own.
 */
export function KidsLine({ from }: { from: SplitFrom }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const k = from.kids;
  if (!k || k.running < 1) return null;
  const text = k.running >= k.n ? tr('split.kidsAll', { n: k.n }) : tr('split.kidsSome', { n: k.n, m: k.running });
  return (
    <View pointerEvents="none" style={styles.split}>
      <View style={styles.splitIcon}><Sym name="arrow.turn.down.right" else="chevronRight" size={12} weight="semibold" color={t.textBody} /></View>
      <Text numberOfLines={1} style={[styles.splitText, { color: t.textBody, flexShrink: 1 }]}>{text}</Text>
    </View>
  );
}

/** The button on the right of a card: merge, publish, start are things that really act, so they need a button's weight. A water drop. */
export function RowButton({ label, onPress, disabled, status, feel }: { label: string; onPress: () => void; disabled?: boolean; status?: 'busy' | 'done'; /** Whether tapping vibrates and which kind (ui/feel.ts); if not given, no haptic */ feel?: Feel }) {
  return <Btn kind="warm" size="small" label={label} disabled={disabled} status={status} onPress={onPress} feel={feel} hitSlop={{ top: 8, bottom: 8, left: 8, right: 14 }} style={{ minWidth: 68 }} />;
}

// ---------- Doing ----------

/** Steps done: the big ring on the left, the circle shows "done/total" (the step in progress doesn't count). The groove is concave and the part passed is raised with a line of highlight; with no list there is a dot in the middle */
export function Dial({ ring, color }: { ring?: { n: number; total: number }; color: [string, string] }) {
  const t = useTheme();
  const s = 50, w = 6, r = (s - w) / 2, len = 2 * Math.PI * r, c = s / 2;
  const arc = `${dialArc(ring) * len} ${len}`;
  const dark = t.bg === '#000000';
  return (
    <View style={styles.dial}>
      <Svg width={s} height={s} style={StyleSheet.absoluteFill}>
        <Defs>
          <LinearGradient id="g" x1="0" y1="0" x2="0" y2="1"><Stop offset="0" stopColor={color[0]} /><Stop offset="1" stopColor={color[1]} /></LinearGradient>
          <LinearGradient id="t" x1="0" y1="0" x2="0" y2="1"><Stop offset="0" stopColor={dark ? '#2A2A2C' : '#DDD9D2'} /><Stop offset="1" stopColor={dark ? '#3A3A3C' : '#EFECE7'} /></LinearGradient>
        </Defs>
        <Circle cx={c} cy={c} r={r} stroke="url(#t)" strokeWidth={w} fill="none" />
        <Circle cx={c} cy={c} r={r} stroke="url(#g)" strokeWidth={w} fill="none" strokeLinecap="round" strokeDasharray={arc} rotation={-90} originX={c} originY={c} />
      </Svg>
      {ring ? <Text allowFontScaling={false} style={[styles.dialText, { color: t.text }]}>{ring.total > 9 ? ring.n : `${ring.n}/${ring.total}`}</Text> : <View style={[styles.dot, { backgroundColor: color[1] }]} />}
    </View>
  );
}

export const dialColor = (off: boolean, bad: boolean): [string, string] => (off ? ['#CFC9BF', '#B3ACA0'] : bad ? ['#FF8A82', '#EE3F36'] : ['#6BE487', '#1DB544']);

/** from: the split-off one, under the task name "Split from 'X'" (like the task page; Home "Running" had missed it; tapping it is the same as tapping elsewhere on the card) */
export const RunRow = memo(function RunRow({ task, r, online, offlineSince, now, onOpen, onHide, from }: { task: Task; r: DoingRow; online: boolean; offlineSince: number; now: number; onOpen: (id: string) => void; onHide?: (id: string) => void; from?: SplitFrom }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const line = runLine(task, r, now, tr);
  // Ones stopped by an error aren't running; even if the PC is offline they still say "Failed", not "running since some time"
  const off = offlineSince > 0 && r.dot !== 'fail';
  // Gray only when really offline (PC offline · since some time, about 1 minute with no word from the PC); just opened, back to the foreground, or briefly reconnecting keep last time's look
  const color = dialColor(off, line.bad);
  return (
    <Row
      onPress={() => onOpen(r.id)}
      project={r.project}
      pc={r.pcLabel}
      title={r.name}
      time={shortWhen(useStarted(task.id, task.started_at), now, tr)}
      // When the PC is really offline the dot doesn't blink; while still connecting it keeps last time's look
      mark={r.dot === 'fail' ? 'fail' : line.bad || off ? 'quiet' : 'run'}
      dial={<Dial ring={line.ring} color={color} />}
      // While still connecting and unable to see whether it is moving, the status row doesn't show, and the third line still says "doing"
      sub={off ? tr('tasks.stRanBefore', { time: hhmm(offlineSince) }) : flat(line.sub || (online ? '' : (r.lead ?? '')))}
      subColor={line.bad && !off ? t.redText : undefined}
      // When the PC is really offline it doesn't spin (as in checklist card CL4); while still connecting it keeps last time's look
      beat={off ? undefined : line.beat}
      menu={rowMenu(tr, !!onHide)}
      onMenu={(id) => (id === 'hide' ? onHide?.(r.id) : onOpen(r.id))}
      from={from}
    />
  );
});

// The "Running  command" and "Running  background" row on a card no longer goes separately to the "Still running in the background" page:
// tapping anywhere on the card goes to the conversation page, and background details are reached only from the bottom row of the conversation page.

/** The long-press menu of those task rows: open, ignore (the same thing as swiping left) */
export const rowMenu = (tr: (k: string) => string, hide: boolean, extra: MenuItem[] = []): MenuItem[] => [
  { id: 'open', title: tr('home.btnOpen'), symbol: 'arrow.up.forward.app' },
  ...extra,
  ...(hide ? [{ id: 'hide', feel: 'done' as const, title: tr('tasks.hide'), symbol: 'eye.slash' }] : []),
];

// ---------- Waiting for you: one row, tap to expand in place ----------

const RISK = (t: Palette): Record<ExplainView['impact'], [string, string]> => ({ read: [t.okBg, t.greenText], local: [t.blueBg, t.blueFg], remote: [t.riskBg, t.redText], delete: [t.riskBg, t.redText], unknown: [t.iconBg, t.yellowText] });

/** The consequence tag and the original command, one line (lines lines) shown first; tap once to see the full text */
export function Effect({ impact: raw, command, lines = 1 }: { impact?: string; command?: string; lines?: number }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const dark = useScheme() === 'dark';
  const [all, setAll] = useState(false);
  const risk: Record<string, [string, string]> = RISK(t);
  const impact = raw && (risk[raw] ? raw : 'unknown'); // A kind that only newer PCs have is treated as "look at the original first"
  if (!impact && !command) return null;
  const [bg, fg] = risk[impact || 'unknown'];
  return (
    <Pressable accessibilityRole="button" accessibilityState={{ expanded: all }} onPress={() => (animateNextLayout(), setAll(!all))} style={[styles.effect, well(dark), all ? styles.effectAll : null]}>
      {impact ? <View style={[styles.risk, { backgroundColor: bg }]}><Text style={{ color: fg, fontSize: 13, fontWeight: '700' }}>{tr(`home.impact.${impact}`)}</Text></View> : null}
      {command ? <Text selectable={all} numberOfLines={all ? undefined : lines} style={[styles.code, { color: t.textBody }, all ? null : { flex: 1 }]}>{command}</Text> : null}
    </Pressable>
  );
}

/**
 * The expanded card: the same white as other rows and read the same way, just one size larger text, with what you need to tap beneath it.
 * Anywhere on the whole card except the buttons and the original command goes to this thing (it used to be only the title lines that were tappable,
 * and tapping the description beneath did nothing, so people thought it couldn't enter the task). A press gets a background tint like other rows; it changes a little late so a finger just swiping to scroll doesn't flash it.
 * The outer layer isn't treated as one reading unit, and the buttons inside are still read one by one; when reading, "Open" lands on the title.
 */
export function OpenCard({ project, pc, title, need, ask, time, onPress, from, copy, children }: { /** The text copied on long-press of this card (the question and options); if not given, no long press is attached */ copy?: string; project?: string | null; pc?: string; /** The window's title, boldest (the information is in order: which project, the window's title, what decision is needed; the most important is the window's title) */ title: string; /** The "Needs you  Allow" row */ need?: string; /** The thing to decide itself (what the command does, what is asked), written under "Needs you" */ ask?: string; time?: string; onPress: () => void; /** Split off: under the title "Split from 'X'" */ from?: SplitFrom; children: React.ReactNode }) {
  const t = useTheme();
  const [down, setDown] = useState(false);
  const press = { onPress, onPressIn: () => setDown(true), onPressOut: () => setDown(false) };
  const card = (
    <Pressable accessible={false} accessibilityRole="button" unstable_pressDelay={90} {...press} style={[rowCard(t), styles.open, down ? { backgroundColor: t.secondary } : null]}>
      <Pressable accessibilityRole="button" {...press} style={{ gap: 3 }}>
        <View style={styles.top}>
          <View style={{ flex: 1 }}><Project name={project} pc={pc} /></View>
          {time ? <Text style={[styles.time, { color: t.textSub }]}>{time}</Text> : null}
        </View>
        <Text numberOfLines={2} lineBreakStrategyIOS="standard" style={[styles.openTitle, { color: t.text }]}>{noOrphan(title)}</Text>
        {from?.by || from?.name ? <SplitLine from={from} /> : null}
        {/* A dot of the same color in front of "Needs you  Allow" (it used to be at the top right, right of the time) */}
        {need ? <Led mark="need" color={t.accentText}><Text numberOfLines={1} style={[styles.need, { color: t.accentText }]}>{need}</Text></Led> : null}
        {ask ? <Text lineBreakStrategyIOS="standard" style={[styles.ask, { color: t.text }]}>{ask}</Text> : null}
      </Pressable>
      {children}
    </Pressable>
  );
  return copy ? <Copyable text={copy} corner={ROW_R} backing={t.card}>{card}</Copyable> : card;
}

export { BigButton } from '../../ui/buttons';

/** About how many Chinese characters wide a string is: a Chinese character counts 1, others 0.55 */
export const ems = (x: string): number => [...x].reduce((n, c) => n + (c.charCodeAt(0) > 0x2e80 ? 1 : 0.55), 0);

/** Next to a big one, "Later" takes a third (just the width of the text is too small) */
export const LATER_W: ViewStyle = { minWidth: 106 };

type DecisionProps = {
  v: CardView;
  /** When that task started */
  started?: string | null;
  open: boolean;
  online: boolean;
  handledOnPc?: boolean;
  deliveredHere?: boolean;
  isLater?: boolean;
  onToggle: (id: string) => void;
  onOpen: (v: CardView) => void;
  onGone?: (id: string) => void;
  onLater?: (id: string, on: boolean) => void;
  /** In "Handle later": the long-press menu has an extra "Ignore" item */
  onIgnore?: () => void;
  /** Which one that task was split from: the card gets an extra line "Split from 'X'" (tapping it is the same as tapping elsewhere on the card) */
  from?: SplitFrom;
};

export const HomeDecision = memo(function HomeDecision({ v, started, open, online, handledOnPc, deliveredHere, isLater = false, onToggle, onOpen, onGone, onLater, onIgnore, from }: DecisionProps) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const { state, hidden, handedLine, chosen, shakeAt, tap, locked, pill } = useAnswering({ v, computerOnline: online, handledOnPc, deliveredHere, onGone: onGone && (() => onGone(v.id)) });
  const time = shortWhen(useStarted(v.taskId, started), Date.now(), tr);
  if (hidden) return null;
  const { head: title, rest } = splitAsk(v.short ?? v.title);
  // Project -> window title (boldest) -> what you need to decide (previously the boldest was the thing to decide, with the task name below).
  // When the window isn't known (the release card), the bold text still writes the thing itself, and it isn't written again below
  const need = needOfView(v, tr);
  const name = v.source || title;
  const what = v.source ? need.what : undefined;

  if (handedLine || state.kind === 'handled') {
    const allowed = handedLine && (!chosen || chosen.startsWith('allow'));
    return (
      <View style={[rowCard(t), styles.row, { flexDirection: 'row', alignItems: 'center', gap: 10 }]}>
        <View style={styles.lead}><Sym name="checkmark.circle" else="checkTiny" size={21} weight="medium" color={allowed ? t.okMark : t.textSub} /></View>
        <Text numberOfLines={2} style={[styles.sub, { flex: 1, color: t.textSub }]}>{allowed ? tr('pane.allowedLine', { title }) : answerLabel(state, '', tr, title)}</Text>
      </View>
    );
  }

  const menu: MenuItem[] = [
    { id: 'open', title: tr('home.btnOpen'), symbol: 'arrow.up.forward.app' },
    ...(onLater ? [{ id: 'later', feel: 'done' as const, title: tr(isLater ? 'pane.backToDecide' : 'pane.later'), symbol: 'clock' }] : []),
    ...(onIgnore ? [{ id: 'ignore', feel: 'done' as const, title: tr('pane.ignore'), symbol: 'eye.slash' }] : []),
    // The card's question and options can be copied: a collapsed row gets an extra item in its long-press menu; an expanded card's long press shows a "Copy" item (no "Select text" bottom sheet)
    { id: 'copy', title: tr('common.copy'), symbol: 'doc.on.doc' },
  ];
  const copy = cardCopyText(v);
  const pick = (id: string) => (id === 'copy' ? void copyNow(copy) : id === 'later' ? onLater?.(v.id, !isLater) : id === 'ignore' ? onIgnore?.() : onOpen(v));
  // Plans, releases, several questions at once, and large diffs to review: can't be answered here, tap in to look
  const split = { from };
  // The collapsed row: tap to expand in place. Ones that must be tapped into to answer (several questions at once, several choices, plans, releases) expand the same way, no longer one inconspicuous white card
  // (with several options, collapsing to a white card is easy to overlook)
  if (!open && state.kind === 'idle') {
    return <Row expands project={v.project} title={name} time={time} mark="need" tag={flat(need.head)} tagColor={t.accentText} sub={what} onPress={() => (onToggle(v.id))} menu={menu} onMenu={pick} {...split} />;
  }

  const isQuestion = !!v.options || v.kind === 'question';
  const later = onLater && !locked ? <BigButton n={3} label={tr(isLater ? 'home.btnBack' : 'home.btnLater')} say={tr(isLater ? 'pane.backToDecide' : 'pane.later')} onPress={() => onLater(v.id, !isLater)} feel="done" style={isQuestion ? LATER_W : { flex: 1 }} /> : null;
  if (!v.inline) {
    // Can't be answered here: write out each question (at most 3, one per row), below which "Later" and a solid orange "Go answer", tapping goes to the conversation page to answer
    // Several questions: each question; release: the few things this release carries; plan: the first two steps (the plan's name is written on the row above)
    const asks = v.parts && v.parts.length > 1 ? v.parts.map((x) => x.question) : v.kind === 'release' || v.kind === 'plan' ? (v.lines ?? []) : [];
    const SHOW = 3;
    // The kind that can't be answered on the phone and needs the PC (several choices plus self-written): say so honestly, and the button just says "Open"
    const pcOnly = !!v.note && !v.parts;
    const go = v.kind === 'plan' ? 'home.goPlan' : v.kind === 'release' ? 'home.goRelease' : pcOnly ? 'home.btnOpen' : 'home.goAnswer';
    return (
      <OpenCard copy={copy} project={v.project} title={name} need={flat(need.head)} ask={!v.source || (asks.length > 0 && v.kind !== 'plan') ? undefined : title} time={time} onPress={() => onOpen(v)} {...split}>
        {asks.length ? (
          <View style={{ gap: 4 }}>
            {asks.slice(0, SHOW).map((x, i) => (
              <View key={i} style={styles.askRow}>
                <Text style={[styles.askNo, { color: t.textSub }]}>{i + 1}</Text>
                <Text numberOfLines={1} style={[styles.sub, { color: t.textBody, flex: 1 }]}>{x.replace(/\s+/g, ' ').trim()}</Text>
              </View>
            ))}
            {asks.length > SHOW ? <Text style={[styles.sub, { color: t.textSub }]}>{tr('home.moreParts', { n: asks.length - SHOW })}</Text> : null}
          </View>
        ) : null}
        {v.subtitle && v.kind !== 'release' ? <Text style={[styles.sub, { color: t.textSub }]}>{v.subtitle}</Text> : null}
        {/* This question came with a figure: the card doesn't draw it, only a reminder; tap the card to go to the task page and answer while looking at the figure */}
        {v.drawing ? <Text style={[styles.steps, { color: t.textSub }]}>{tr('pane.withDrawing')}</Text> : null}
        {pcOnly ? <Text style={[styles.steps, { color: t.textSub }]}>{v.note}</Text> : null}
        <View style={styles.buttons}>
          {later}
          <BigButton n={1} label={tr(go)} onPress={() => onOpen(v)} style={{ flex: 1.7 }} />
        </View>
      </OpenCard>
    );
  }
  const bad = state.kind === 'failed' || state.kind === 'expired' ? answerLabel(state, '', tr) : null;
  const picked = 'choice' in state && locked ? state.choice : null;
  const explain = v.choices.find((c) => c.id === 'explain');
  const buttons = v.choices.filter((c) => c.id !== 'explain').filter((c) => !picked || c.label === picked || !v.choices.some((x) => x.label === picked));
  // "Needs the PC" has only one "Got it": drawn as one button like a permission card (a lighter kind), not listed as options, no "write my own"
  const options = v.options ?? (v.kind === 'question' && !v.atComputer ? v.choices.map((c) => ({ id: c.id, label: c.label, description: undefined })) : undefined);
  // Without "Don't understand", "Later" sits in one row with deny and allow; languages that don't fit still start another row
  const oneRow = !!later && !explain && !options && [tr('home.btnLater'), ...buttons.map((c) => c.label)].reduce((n, x) => n + ems(x), 0) <= 12;
  // The protagonist of a question: the one marked recommended, or the first if none is marked (Claude puts the most likely first)
  const lead = Math.max(0, options?.findIndex((o) => splitRec(o.label).rec) ?? 0);
  return (
    <OpenCard copy={copy} project={v.project} title={name} need={flat(need.head)} ask={v.source ? title : undefined} time={time} onPress={() => onOpen(v)} {...split}>
      {rest ? <Text lineBreakStrategyIOS="standard" style={[styles.rest, { color: t.textBody }]}>{rest}</Text> : null}
      {v.explain && v.explain.steps.length > 1 ? <Text numberOfLines={3} style={[styles.steps, { color: t.textBody }]}>{v.explain.steps.map((x, i) => `${i + 1}.\u00a0${x}`).join('  ') /* The number stays with its step */}</Text> : null}
      <Effect impact={v.explain?.impact} command={v.body} />
      {v.subtitle ? <Text style={[styles.sub, { color: t.textSub }]}>{v.subtitle}</Text> : null}
      {v.diff ? <DiffBlock lines={v.diff} /> : null}
      {v.note ? <Text numberOfLines={3} style={[styles.steps, { color: t.textSub }]}>{v.note}</Text> : null}
      {v.drawing ? <Text style={[styles.steps, { color: t.textSub }]}>{tr('pane.withDrawing')}</Text> : null}
      {isQuestion && v.sayNote ? <Text style={[styles.steps, { color: t.textSub }]}>{v.sayNote}</Text> : null}
      {options ? (
        <Shake at={shakeAt} style={{ gap: 10 }}>
          {options.map((o, i) => {
            const sel = picked === o.label;
            const st = pill(sel);
            const { label } = splitRec(o.label);
            return (
              <Option key={o.id} lead={i === lead} label={sel ? answerLabel(state, label, tr) : label} note={sel ? undefined : o.description} status={st} disabled={locked} faded={locked && !sel} onPress={() => tap(o.id, o.label)} />
            );
          })}
          {locked ? null : (
            <View style={styles.buttons}>
              {later}
              <BigButton n={3} icon="write" label={tr('home.own')} onPress={() => onOpen(v)} style={{ flex: 1 }} />
            </View>
          )}
        </Shake>
      ) : (
        <Shake at={shakeAt} style={{ gap: 10 }}>
          <View style={styles.buttons}>
          {oneRow ? later : null}
          {buttons.map((c) => {
            const sel = picked === c.label;
            const st = pill(sel);
            const on = c.primary && (!sel || st);
            const label = sel ? answerLabel(state, c.label, tr) : c.label;
            const go = locked ? undefined : () => tap(c.id, c.label);
            return <BigButton key={c.id} n={on ? 1 : v.atComputer ? 2 : 3} status={st} label={label} disabled={locked && !sel} onPress={go} style={{ flex: on ? 1.7 : 1 }} />;
          })}
          </View>
          {/* "Later" and "Don't understand" are written as words (just a clock and a question mark don't show the meaning); four words don't fit in one row */}
          {(later && !oneRow) || (explain && !locked) ? (
            <View style={styles.buttons}>
              {later}
              {explain && !locked ? <BigButton n={3} label={explain.label} onPress={() => tap(explain.id, explain.label)} style={{ flex: 1 }} /> : null}
            </View>
          ) : null}
        </Shake>
      )}
      {bad ? <Text style={[styles.sub, { color: t.redText }]}>{bad}</Text> : null}
    </OpenCard>
  );
});

// Numbers use the system's rounded font (like Fitness and Clock); Android doesn't have it, so use the default
const ROUNDED = Platform.OS === 'ios' ? { fontFamily: 'ui-rounded' } : null;

export const styles = StyleSheet.create({
  round: { ...ROUNDED, fontVariant: ['tabular-nums'] },
  dockWrap: { position: 'absolute', top: 0, left: 0, right: 0 },
  fade: { position: 'absolute', top: 0, left: 0, right: 0 },
  usage: { flexDirection: 'row', alignItems: 'center', gap: 8, height: DOCK_H, paddingHorizontal: 16 }, // 16 from the edge, same as system apps
  // Top row: items left-aligned (gap is given in the component by screen width), text size 15, amount size 16 medium weight
  glance: { flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', justifyContent: 'flex-start', height: DOCK_H },
  glanceDot: { marginLeft: 9 },
  glanceItem: { flexDirection: 'row', alignItems: 'center', gap: 5, flexShrink: 0 },
  glanceName: { fontSize: 15, fontWeight: '500' },
  glanceNameSmall: { fontSize: 13 },
  glanceMoney: { ...ROUNDED, fontSize: 16, fontWeight: '500', fontVariant: ['tabular-nums'] },
  roundBtn: { marginRight: 6 },
  roundSpace: { width: ROUND + 6 },
  usageLabel: { flexGrow: 0, flexShrink: 1, minWidth: 0 },
  halo: { marginLeft: -4, width: 16, height: 16, borderRadius: 8, alignItems: 'center', justifyContent: 'center' },
  dot: { width: 8, height: 8, borderRadius: 4 },
  mark: { width: 8, height: 8, borderRadius: 4 },
  pin: { marginRight: -5 },
  markLine: { height: 20, justifyContent: 'center' },
  led: { flexDirection: 'row', alignItems: 'flex-start', gap: 6 },
  ledDot: { marginRight: 6 },
  need: { fontSize: 15, lineHeight: 20, fontWeight: '600' },
  ask: { fontSize: 17, lineHeight: 23, fontWeight: '500' },
  askRow: { flexDirection: 'row', gap: 8 },
  askNo: { fontSize: 15, lineHeight: 20, fontVariant: ['tabular-nums'], minWidth: 10 },
  small: { fontSize: 13 },
  num: { ...ROUNDED, fontSize: 14, fontWeight: '600', fontVariant: ['tabular-nums'] },
  head: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 18, marginTop: 18 },
  headText: { fontSize: 22, lineHeight: 28, fontWeight: '700' },
  headRight: { marginLeft: 'auto', flexDirection: 'row', alignItems: 'center', gap: 2 },
  later: { alignSelf: 'center', marginBottom: -8, flexDirection: 'row', alignItems: 'center', gap: 2, minHeight: 36, paddingHorizontal: 16 },
  laterAlone: { marginBottom: 0, minHeight: 32 },
  project: { fontSize: 15, lineHeight: 20 },
  dial: { width: 50, height: 50, alignItems: 'center', justifyContent: 'center' },
  dialText: { ...ROUNDED, fontSize: 15, fontWeight: '700', letterSpacing: -0.4 },
  row: { flexDirection: 'row', alignItems: 'center', paddingVertical: 15, paddingHorizontal: 18, gap: 16, minHeight: 60 },
  top: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  subRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 10 },
  beat: { flexDirection: 'row', alignItems: 'center', height: 20 },
  beatText: { fontSize: 15, lineHeight: 20, fontWeight: '600', flexShrink: 1 },
  split: { flexDirection: 'row', alignItems: 'center', alignSelf: 'flex-start', maxWidth: '100%' },
  splitText: { fontSize: 14, lineHeight: 18 }, // When the description runs two lines, the start time aligns with the first line
  splitName: { fontWeight: '600' },
  splitIcon: { width: 16, marginRight: 3, alignItems: 'center' },
  // Task name size 17 not bold, same as the "tasks in the last 7 days" page; the big opened card (openTitle) stays size 20 bold
  title: { fontSize: 17, lineHeight: 23 },
  sub: { fontSize: 15, lineHeight: 20 },
  time: { fontSize: 14, lineHeight: 18, fontVariant: ['tabular-nums'] },
  head2: { flexDirection: 'row', alignItems: 'center', gap: 14 },
  mid: { flex: 1, minWidth: 0, gap: 3 },
  lead: { width: 26, height: 26, alignItems: 'center', justifyContent: 'center' },
  open: { padding: 18, paddingTop: 16, gap: 14 },
  openTitle: { fontSize: 20, fontWeight: '700', lineHeight: 27 },
  effect: { flexDirection: 'row', alignItems: 'center', gap: 8, borderRadius: 14, borderCurve: 'continuous', paddingVertical: 9, paddingHorizontal: 10 },
  effectAll: { flexDirection: 'column', alignItems: 'flex-start' },
  risk: { borderRadius: 7, paddingHorizontal: 7, paddingVertical: 2 },
  code: { fontFamily: MONO, fontSize: 13, lineHeight: 19 },
  steps: { fontSize: 15, lineHeight: 21 },
  rest: { fontSize: 15, lineHeight: 21 },
  buttons: { flexDirection: 'row', alignItems: 'center', gap: 10 },
});
