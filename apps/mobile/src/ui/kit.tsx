// Shared building blocks for all pages. Pages should not re-implement these looks.
import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { AccessibilityInfo, ActivityIndicator, Animated, Easing, LayoutAnimation, Pressable, StyleSheet, Text, View, ViewStyle, TextStyle, Platform } from 'react-native';
import { parse, SvgAst, type JsxAST } from 'react-native-svg';
import { useTranslation } from 'react-i18next';
import { useTheme } from '../theme/ThemeProvider';
import type { Palette } from '../theme/tokens';
import { primaryFill, radius, space } from '../theme/tokens';
import { icons, IconName } from './icons';
import { NativeSymbol } from './native/symbolView';
import { offLook, tone, toneText } from './buttons';
import { fit } from './fit.ts';
import type { Feel } from './feel.ts';
import { haptic } from './native';
import { Sheet } from './Sheet';

// E line icons: source art is in assets/icon/ui/. Without size, drawn at the size shown in the design; size is the long edge.
// Stroke widths are the source art values, not unified. color replaces currentColor, track replaces the light base ring of rings and spinners (default ringTrack).
// The source art of an icon is a string that must be parsed before drawing; parse each icon once per color (a card has several icons, a page dozens)
const read = new Map<string, JsxAST | null>();
function astOf(xml: string): JsxAST | null {
  let ast = read.get(xml);
  if (ast === undefined) {
    if (read.size > 500) read.clear();
    read.set(xml, (ast = parse(xml)));
  }
  return ast;
}
// On iPhone always use system icons (hand-drawn ones are less refined): uniform stroke, clean edges; they take the same space as before, so pages need no changes.
// [system icon name, font size as a fraction of the long edge]. Unmatched ones (the Apple logo) are drawn from the source art; Android has no system icons, so it draws from the source art.
const SF: Partial<Record<IconName, [string, number, ('regular' | 'medium' | 'semibold' | 'bold')?]>> = {
  alertCircle: ['exclamationmark.circle', 0.82, 'regular'], arrowDown: ['arrow.down', 0.86], arrowRight: ['arrow.right', 0.86], back: ['chevron.left', 0.92], ban: ['nosign', 0.86],
  camera: ['camera', 0.8, 'medium'], checkDone: ['checkmark.circle.fill', 0.9], checkLarge: ['checkmark', 0.78], checkOption: ['checkmark', 0.8], checkTiny: ['checkmark', 0.86, 'bold'], checkVerify: ['checkmark.seal', 0.82],
  chevronDownSmall: ['chevron.down', 0.9], chevronDown: ['chevron.down', 0.72], chevronRight: ['chevron.right', 1], chevronUp: ['chevron.up', 0.72], clock: ['clock', 0.86], closeSmall: ['xmark', 1, 'bold'],
  command: ['terminal', 0.8, 'medium'], compact: ['arrow.down.right.and.arrow.up.left', 0.8, 'medium'], dismiss: ['xmark', 0.8], eyeOff: ['eye.slash', 0.74, 'medium'], file: ['doc', 0.82, 'medium'], folder: ['folder', 0.8, 'medium'],
  info: ['info.circle', 0.86, 'medium'], model: ['cpu', 0.8, 'medium'], more: ['ellipsis', 0.95], offline: ['wifi.slash', 0.74, 'medium'], photo: ['photo', 0.8, 'medium'], plus: ['plus', 0.95], search: ['magnifyingglass', 0.9],
  searchEmpty: ['magnifyingglass', 0.86, 'medium'], slash: ['command', 0.8, 'medium'], timer: ['timer', 0.86, 'medium'], typeCommand: ['terminal', 0.74, 'medium'], typeEdit: ['square.and.pencil', 0.78, 'medium'],
  typeMerge: ['arrow.triangle.merge', 0.8, 'medium'], typePlan: ['list.bullet', 0.8, 'medium'], typeQuestion: ['questionmark', 0.8], typeRelease: ['arrow.up', 0.8], typeWeb: ['globe', 0.82, 'medium'], typeWindowAsks: ['bubble.left', 0.78, 'medium'],
};
export function Icon({ name, size, color, track, style }: { name: IconName; size?: number; color?: string; track?: string; style?: ViewStyle }) {
  const t = useTheme();
  const ic = icons[name];
  const k = size ? size / Math.max(ic.w, ic.h) : 1;
  const w = ic.w * k, h = ic.h * k;
  const sf = NativeSymbol ? SF[name] : undefined;
  if (NativeSymbol && sf) {
    const out = Math.ceil(Math.max(w, h) * 0.5); // system icons can be slightly wider than the source art on every side; leave extra room so nothing is clipped
    return (
      <View style={[{ width: w, height: h }, style]} pointerEvents="none" accessible={false}>
        <NativeSymbol name={sf[0]} size={Math.round(Math.max(w, h) * sf[1] * 2) / 2} weight={sf[2] ?? 'semibold'} color={color ?? t.textSub} style={{ position: 'absolute', left: -out, right: -out, top: -out, bottom: -out }} />
      </View>
    );
  }
  const xml = ic.xml.replace(/currentColor/g, color ?? t.textSub).replace(/TRACK/g, track ?? t.ringTrack);
  return (
    <View style={style} pointerEvents="none" accessible={false}>
      <SvgAst ast={astOf(xml)} override={{ width: w, height: h }} />
    </View>
  );
}

/** Spinner: uses the system one (a hand-drawn ring looks rough). small is for buttons and small text; omit it for a block that is waiting as a whole. */
export function Spinner({ small, size, color }: { small?: boolean; size?: number; color?: string }) {
  const t = useTheme();
  const s = size ?? (small ? 18 : 30);
  const big = s >= 28;
  return <ActivityIndicator accessibilityRole="progressbar" size={big ? 'large' : 'small'} color={color ?? (small ? t.text : t.textSub)} style={{ width: s, height: s, transform: [{ scale: Platform.OS === 'ios' ? s / (big ? 37 : 22) : 1 }] }} />;
}

/** Pace of the send feedback (same set as on Mac): about 0.3 s, ease-out, no bounce. */
export const MOTION_MS = 300;
/** How long the green check "the window received it" stays before it folds away. */
export const DELIVERED_HOLD_MS = 1000;

/** System "Reduce Motion" is on: no wiggle, no slide, only change color and text. */
export function useReduceMotion(): boolean {
  const [on, setOn] = useState(false);
  useEffect(() => {
    let alive = true;
    AccessibilityInfo.isReduceMotionEnabled().then((v) => { if (alive) setOn(v); }).catch(() => {});
    const sub = AccessibilityInfo.addEventListener('reduceMotionChanged', setOn);
    return () => { alive = false; sub.remove(); };
  }, []);
  return on;
}

// For places outside components (a row folds right after a button tap): is system "Reduce Motion" on right now
let reduceNow = false;
AccessibilityInfo.isReduceMotionEnabled().then((v) => { reduceNow = v; }).catch(() => {});
AccessibilityInfo.addEventListener('reduceMotionChanged', (v) => { reduceNow = v; });

/** Slide the next layout change (one item folds away, the ones below move up) at the same pace; jump directly when Reduce Motion is on. */
export function animateNextLayout(reduce: boolean = reduceNow) {
  if (reduce) return;
  LayoutAnimation.configureNext({
    duration: MOTION_MS,
    create: { type: LayoutAnimation.Types.easeOut, property: LayoutAnimation.Properties.opacity },
    update: { type: LayoutAnimation.Types.easeOut },
    delete: { type: LayoutAnimation.Types.easeOut, property: LayoutAnimation.Properties.opacity },
  });
}

/** How long a temporary row such as "Ignored · Undo" stays before it is dismissed: same everywhere on phone and Mac (4 seconds) */
export const UNDO_MS = 4000;

/**
 * Fold that row when time is up: fade out first, then smoothly collapse the height so the rows below move up (same as animateNextLayout);
 * with system Reduce Motion on, only fade out, no slide.
 */
export function animateRemove(reduce: boolean = reduceNow) {
  if (!reduce) return animateNextLayout(false);
  LayoutAnimation.configureNext({ duration: MOTION_MS, delete: { type: LayoutAnimation.Types.easeOut, property: LayoutAnimation.Properties.opacity } });
}

/** Shake left and right once when delivery fails (like a wrong password on Mac): shakes once whenever `at` changes to a new value; no shake with Reduce Motion. */
export function Shake({ at, children, style }: { at: number; children: React.ReactNode; style?: ViewStyle | ViewStyle[] }) {
  const x = useRef(new Animated.Value(0)).current;
  const reduce = useReduceMotion();
  useEffect(() => {
    if (!at || reduce) return;
    const step = (v: number) => Animated.timing(x, { toValue: v, duration: 50, easing: Easing.out(Easing.quad), useNativeDriver: true });
    Animated.sequence([step(9), step(-7), step(5), step(-3), step(0)]).start();
  }, [at, reduce, x]);
  return <Animated.View style={[style as ViewStyle, { transform: [{ translateX: x }] }]}>{children}</Animated.View>;
}

/** The "›" at the far right of a row (chevron-right, 7×12, #C4BEB3) */
export function Chevron({ color }: { color?: string } = {}) {
  const t = useTheme();
  return <Icon name="chevronRight" color={color ?? t.chevron} />;
}

/**
 * Group header when two or more computers are connected.
 * kind 'name': small group header on the task page ("Working", "Done, one step left for you"), laptop icon + computer name (TaskM_C);
 * kind 'status': group header for by-project and new-task project picking, online green dot / offline gray dot + "{computer name} · Online / Offline" (TaskPM, NTM_A).
 */
export function PcGroupHeader({ label, online, noLink, kind = 'name' }: { label: string; online: boolean; /** The phone itself is not connected: it cannot know whether the computer is online, so show "Not connected yet" */ noLink?: boolean; kind?: 'name' | 'status' }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  return (
    <View style={{ paddingHorizontal: 18, marginTop: 8, flexDirection: 'row', alignItems: 'center', gap: 8 }} accessibilityRole="header">
      <Text style={{ color: t.textBody, fontSize: 15, fontWeight: '600', flexShrink: 1 }}>{label}</Text>
      {kind === 'status' ? <Text style={{ color: online ? t.greenText : t.textSub, fontSize: 15 }}>{online ? tr('computers.online') : tr(noLink ? 'computers.notLinked' : 'computers.offlineJust')}</Text> : null}
    </View>
  );
}

// G card: white background, continuous corners, no shadow or border, separated by the background color (same across the whole app)
export function cardStyle(t: Palette, _big = false): ViewStyle {
  return { backgroundColor: t.card, borderRadius: radius.card, borderCurve: 'continuous' };
}

/** Background of the primary action button: orange, light on top and dark at the bottom, no glow */
export function primaryStyle(t: Palette): ViewStyle {
  return { backgroundColor: t.primary, experimental_backgroundImage: primaryFill };
}

export function Card({ children, style, big, onPress, label }: { children: React.ReactNode; style?: ViewStyle | ViewStyle[]; big?: boolean; onPress?: () => void; label?: string }) {
  const t = useTheme();
  const base = [cardStyle(t, big), kit.cardPad, style];
  if (!onPress) return <View style={base}>{children}</View>;
  return (
    <Pressable onPress={onPress} accessibilityRole="button" accessibilityLabel={label} style={({ pressed }) => [...base, { opacity: pressed ? 0.75 : 1 }]}>
      {children}
    </Pressable>
  );
}

// D offline banner: #EFECE6, radius 20, offline icon, title 16/600, description 14
export function OfflineBanner({ title, body, icon = 'offline' }: { title: string; body?: string; icon?: IconName }) {
  const t = useTheme();
  return (
    <View style={[kit.banner, { backgroundColor: t.card }]} accessibilityRole="alert">
      <Icon name={icon} size={22} color={t.textSub} style={{ marginTop: 1 }} />
      <View style={{ flex: 1, gap: 2 }}>
        <Text style={[kit.bannerTitle, { color: t.text }]}>{title}</Text>
        {body ? <Text style={[kit.bannerBody, { color: t.textSub }]}>{body}</Text> : null}
      </View>
    </View>
  );
}

// H small pill (project tag, permission pill)
export function Pill({ label, onPress, icon, size = 'small', tone, style }: { label: string; onPress?: () => void; icon?: IconName; size?: 'small' | 'big'; tone?: 'accent'; style?: ViewStyle }) {
  const t = useTheme();
  const big = size === 'big';
  const color = tone === 'accent' ? t.accentText : big ? t.text : t.textSub;
  const body = (
    <>
      {icon ? <Icon name={icon} size={big ? 16 : 13} color={color} /> : null}
      <Text style={{ fontSize: big ? 15 : 13, lineHeight: big ? 20 : 16, fontWeight: '500', color }} numberOfLines={1}>{label}</Text>
    </>
  );
  const st = [kit.pill, { backgroundColor: t.secondary, minHeight: big ? 36 : 22, paddingHorizontal: big ? 14 : 9 }, style];
  if (!onPress) return <View style={st}>{body}</View>;
  return (
    <Pressable onPress={onPress} accessibilityRole="button" accessibilityLabel={label} hitSlop={big ? 4 : 11} style={({ pressed }) => [...st, { opacity: pressed ? 0.7 : 1 }]}>
      {body}
    </Pressable>
  );
}

// I command box: monospace 14, #F5F2EC, radius 14, padding 12/14, wraps only at spaces (no truncation)
export const MONO = Platform.select({ ios: 'Menlo', default: 'monospace' });
export function CmdBox({ text, style }: { text: string; style?: ViewStyle }) {
  const t = useTheme();
  return (
    <View style={[kit.cmd, { backgroundColor: t.cmdBg }, style]}>
      <Text selectable style={[kit.cmdText, { color: t.text }]} textBreakStrategy="simple">{text}</Text>
    </View>
  );
}

// C buttons on a card: 50-high pill, size 17; primary 700, secondary 500. compact is the 44-high size 15 one in the Today list.
export function PillButton({ label, onPress, kind = 'secondary', disabled, compact, tight, style, textStyle, danger, status, feel }: {
  label: string; onPress?: () => void; kind?: 'primary' | 'secondary' | 'option'; disabled?: boolean; compact?: boolean; style?: ViewStyle | ViewStyle[]; textStyle?: TextStyle; danger?: boolean;
  /** After sending to Claude: busy spins in place with the color unchanged; done turns into a green check "the window received it". */
  status?: 'busy' | 'done';
  /** Narrow buttons three in a row: leave only 6 on each side; a single word must not break ("Autoris / er"); shrink the font only if it still does not fit. */
  tight?: boolean;
  /** Which haptic on tap: write it for deciding something or choosing something; walking actions (next page, back, cancel, expand) do not write it, so no haptic */
  feel?: Feel;
}) {
  const oneWord = !!tight && !/\s/.test(label.trim());
  const t = useTheme();
  const primary = kind === 'primary';
  const done = status === 'done';
  // Light to dark, same set as ui/buttons.tsx: primary is solid orange, question options one step lighter, the rest lightest; destructive uses a light red background with red text
  const n = primary ? 1 : kind === 'option' ? 2 : 3;
  const off = disabled && !status ? (danger ? { look: { backgroundColor: t.dangerBg }, fg: t.redText, opacity: 0.4 } : offLook(t, n)) : null;
  const look: ViewStyle = done ? { backgroundColor: t.okBg } : (off?.look ?? (danger ? { backgroundColor: t.dangerBg } : tone(t, n)));
  const fg = done ? t.greenText : (off?.fg ?? (danger ? t.redText : toneText(t, n)));
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled: !!disabled || !!status, busy: status === 'busy' }}
      accessibilityLiveRegion={status ? 'polite' : undefined}
      onPress={onPress ? () => (feel && haptic(feel), onPress()) : undefined}
      disabled={disabled || !onPress || !!status}
      style={({ pressed }) => [
        { minHeight: compact ? 44 : space.buttonH, borderRadius: compact ? 22 : radius.button, alignItems: 'center', justifyContent: 'center', paddingHorizontal: tight ? 6 : 16, paddingVertical: 8, opacity: off?.opacity ?? (pressed ? 0.75 : 1) },
        look,
        style as ViewStyle,
      ]}
    >
      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8 }}>
        {status === 'busy' ? <Spinner small color={fg} /> : null}
        {done ? <Icon name="checkTiny" size={15} color={fg} /> : null}
        <Text key={label} lineBreakStrategyIOS="standard" {...(oneWord ? fit(compact ? 15 : 17, 13) : null)} style={[{ fontSize: compact ? 15 : 17, fontWeight: '600', color: fg, textAlign: 'center', flexShrink: 1 }, textStyle]}>{label}</Text>
      </View>
    </Pressable>
  );
}

// K bottom white-card confirm: title, one or two lines of description, below it a full-width light red row that does the thing and a full-width light gray row that does not
type ConfirmOpts = { title: string; body?: string; confirm: string; /** null: only one button (just informing) */ cancel?: string | null; danger?: boolean; extra?: React.ReactNode; /** Write done when tapping "Confirm" decides something (remove, undo, delete); leave it out when confirming only moves on, or when the action itself already gives a haptic */ feel?: Feel };
type ConfirmState = ConfirmOpts & { resolve: (ok: boolean) => void };
const ConfirmCtx = createContext<(o: ConfirmOpts) => Promise<boolean>>(async () => false);

/** Usage: const confirm = useConfirm(); if (await confirm({ title, body, confirm: 'Remove' })) … */
export function useConfirm() {
  return useContext(ConfirmCtx);
}

export function ConfirmSheet({ visible, title, body, confirm, cancel, danger = true, onConfirm, onCancel, extra, busy, feel }: ConfirmOpts & { visible: boolean; onConfirm: () => void; onCancel: () => void; busy?: boolean }) {
  const { t: tr } = useTranslation();
  return (
    <Sheet visible={visible} onDismiss={onCancel} title={title} body={body}>
      {extra}
      <View style={{ gap: 10 }}>
        <PillButton label={confirm} onPress={onConfirm} danger={danger} kind={danger ? 'secondary' : 'primary'} disabled={busy} feel={feel} />
        {cancel === null ? null : <PillButton label={cancel ?? tr('common.cancel')} onPress={onCancel} />}
      </View>
    </Sheet>
  );
}

export function ConfirmHost({ children }: { children: React.ReactNode }) {
  const [state, setState] = useState<ConfirmState | null>(null);
  const ref = useRef<ConfirmState | null>(null);
  const ask = useCallback(
    (o: ConfirmOpts) =>
      new Promise<boolean>((resolve) => {
        ref.current?.resolve(false);
        const s = { ...o, resolve };
        ref.current = s;
        setState(s);
      }),
    [],
  );
  const done = (ok: boolean) => {
    ref.current?.resolve(ok);
    ref.current = null;
    setState(null);
  };
  return (
    <ConfirmCtx.Provider value={ask}>
      {children}
      <ConfirmSheet visible={!!state} title={state?.title ?? ''} body={state?.body} confirm={state?.confirm ?? ''} cancel={state?.cancel} danger={state?.danger} extra={state?.extra} feel={state?.feel} onConfirm={() => done(true)} onCancel={() => done(false)} />
    </ConfirmCtx.Provider>
  );
}

/** A notice that only says one thing and offers no choice (replaces Alert.alert(one sentence)): also slides up as a white card from the bottom, with a single "Got it". */
export function useNotice() {
  const confirm = useConfirm();
  const { t: tr } = useTranslation();
  return (title: string, body?: string) => confirm({ title, body, confirm: tr('pairing.gotIt'), danger: false, cancel: null }).then(() => undefined);
}

// A row in a list (the kind not inside Group/Row): left 18, right 16, min height 56
export function ListRow({ children, onPress, minHeight = 56, last, label, style }: { children: React.ReactNode; onPress?: () => void; minHeight?: number; last?: boolean; label?: string; style?: ViewStyle }) {
  const t = useTheme();
  const inner = [kit.listRow, { minHeight }, style];
  return (
    <>
      {onPress ? (
        <Pressable onPress={onPress} accessibilityRole="button" accessibilityLabel={label} style={({ pressed }) => [...inner, pressed ? { backgroundColor: t.secondary } : null]}>
          {children}
        </Pressable>
      ) : (
        <View style={inner}>{children}</View>
      )}
      {last ? null : <View style={[kit.sep, { backgroundColor: t.separator }]} />}
    </>
  );
}

export const kit = StyleSheet.create({
  cardPad: { paddingTop: space.cardTop, paddingHorizontal: space.cardX, paddingBottom: space.cardBottom },
  banner: { borderRadius: radius.card, borderCurve: 'continuous', paddingVertical: 14, paddingHorizontal: 18, flexDirection: 'row', gap: 12 },
  bannerTitle: { fontSize: 16, fontWeight: '600' },
  bannerBody: { fontSize: 15, lineHeight: 20 },
  pill: { borderRadius: radius.pill, flexDirection: 'row', alignItems: 'center', gap: 5, alignSelf: 'flex-start', paddingVertical: 2 },
  cmd: { borderRadius: radius.cmd, borderCurve: 'continuous', paddingVertical: 12, paddingHorizontal: 14 },
  cmdText: { fontFamily: MONO, fontSize: 14, lineHeight: 20 },
  sep: { height: StyleSheet.hairlineWidth, marginLeft: space.rowLeft },
  listRow: { paddingVertical: 10, paddingLeft: space.rowLeft, paddingRight: space.rowRight, flexDirection: 'row', alignItems: 'center', gap: 12 },
});
