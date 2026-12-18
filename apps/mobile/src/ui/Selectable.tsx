// Select text in a conversation in place (replaces the old long-press menu and the "Select text" bottom sheet):
// long-press anywhere and the text is selected in place in the conversation, showing the system's selection handles and menu (Copy, Select All, ...), drag to extend; selection is within one paragraph at a time; across paragraphs use "Copy" under each turn.
// iPhone: RN's <Text selectable> long-press only pops up "Copy" for the whole paragraph, with no selection handles (RN 0.82 RCTParagraphComponentView only handles copy:),
//   so a non-editable multiline text view is used (the system UITextView: selectable but not editable, no keyboard), and layout still relies on the styled runs of <Text> inside (bold, inline code,
//   link colour, headings all kept). <Text onPress> inside the text view does not work: tappable text (links, or others given by tapOf) works out "where was tapped" itself (linkHit.ts),
//   and only a tap counts; releasing after a long-press selection is not a tap (press to release longer than TAP_MS does not count).
//   Collapsed ones showing only a few lines (a collapsed command box, a long code block) remain ordinary text ending with "...", and can be selected in place only after expanding.
// Android: <Text selectable> is already the system's in-place selection; links still use onPress.
// No new component added.
import React, { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { Linking, Platform, StyleSheet, Text, TextInput, View, type GestureResponderEvent, type StyleProp, type TextLayoutLine, type TextStyle, type ViewStyle } from 'react-native';
import type { Span } from './md.ts';
import { cutSpans, edgeOf, hit, linkBoxes, tapRanges, type Line } from './linkHit.ts';

/** Within how long from press to release counts as a "tap"; longer is a long-press selection */
const TAP_MS = 350;

/**
 * The paragraph currently being selected. Collapsed when another paragraph is tapped or text is selected in another: the system does not do it for us and two paragraphs would stay highlighted at once.
 * The non-editable text view sends no onFocus (RN only sends it when editing starts), so it is tracked by "the selected range changed" (onSelectionChange, which the system reports when the user drags a selection);
 * tapping another paragraph (after a tap completes, not on press: scrolling does not count) also collapses it.
 */
let selecting: TextInput | null = null;
const letGo = (keep: TextInput | null) => {
  const s = selecting;
  if (!s || s === keep) return;
  selecting = null;
  s.setSelection(0, 0);
  s.blur();
};

/**
 * This text is still changing (the paragraph Claude is writing, appearing as it goes): drawn as ordinary text first, not selectable.
 * iPhone  * The selectable kind on iPhone is the system text view; when its text changes, its height only catches up on the next change: newly appeared lines are cut off for a second or two and the paragraph below is pushed up
 * （2026-12-09  * (seen in a simulator screen recording). Once writing finishes and it is in the conversation, it is selectable.
 */
export const StillWriting = React.createContext(false);

type Props = {
  style: StyleProp<TextStyle>;
  children: React.ReactNode;
  /** What a tap (not a long-press selection) does; p is the position of the tap within this text */
  onTap?: (p: { x: number; y: number }) => void;
  /** Maximum lines shown when collapsed: still ordinary text ending with "...", not selectable; if not given, the whole paragraph is selectable */
  lines?: number;
  /** How the outer layer is laid out (flex: 1 etc.); an extra wrapper is added only if given */
  box?: StyleProp<ViewStyle>;
  accessibilityRole?: 'header';
  /** Japanese, Korean, French and Spanish do not break lines mid-word */
  lineBreakStrategyIOS?: 'standard';
};

export function SelText({ style, children, onTap, lines, box, accessibilityRole, lineBreakStrategyIOS }: Props) {
  const ref = useRef<TextInput>(null);
  const down = useRef(0);
  useEffect(
    () => () => {
      if (selecting && selecting === ref.current) selecting = null;
    },
    [],
  );
  const writing = useContext(StillWriting);
  const at = (e: GestureResponderEvent) => ({ x: e.nativeEvent.locationX, y: e.nativeEvent.locationY });
  if (Platform.OS !== 'ios' || lines || writing) {
    const text = (
      <Text
        selectable={Platform.OS !== 'ios'}
        accessibilityRole={accessibilityRole}
        lineBreakStrategyIOS={lineBreakStrategyIOS}
        numberOfLines={lines}
        // on iPhone when collapsed it does not take taps: a tap goes to the outside (tapping the whole command box expands it)
        onPress={onTap && Platform.OS !== 'ios' ? (e) => onTap(at(e)) : undefined}
        style={style}
      >
        {children}
      </Text>
    );
    return box ? <View style={box}>{text}</View> : text;
  }
  const input = (
    <TextInput
      ref={ref}
      editable={false}
      multiline
      scrollEnabled={false}
      caretHidden
      spellCheck={false}
      autoCorrect={false}
      accessibilityRole={accessibilityRole}
      lineBreakStrategyIOS={lineBreakStrategyIOS}
      onSelectionChange={(e) => {
        const { start, end } = e.nativeEvent.selection;
        if (end > start) {
          letGo(ref.current);
          selecting = ref.current;
        } else if (selecting === ref.current) selecting = null;
      }}
      onPressIn={() => {
        down.current = Date.now();
      }}
      // collapse other paragraphs' selection only after a tap completes; collapsing on press would also clear the selected text when a scroll starts on another paragraph (found on the simulator).
      // when a scroll starts the system cancels the tap, so it does not get here.
      onPress={(e) => {
        letGo(ref.current);
        if (onTap && Date.now() - down.current < TAP_MS) onTap(at(e));
      }}
      // without explicit padding the multiline text view adds 5 points on top itself (RN's multilineDefault), which does not line up with the original <Text>
      style={[RESET, style]}
    >
      {children}
    </TextInput>
  );
  return box ? <View style={box}>{input}</View> : input;
}

/**
 * Claude  * A paragraph of Claude's words (runs with bold, code, links): selectable in place, tappable text still taps as before. render draws the runs as <Text> (the Markdown.tsx set).
 * Tappable text defaults to URL links (tap to open); other tappable text is given by tapOf: return { key, run } when a run is tappable (adjacent runs with the same key count as one), undefined when not.
 * iPhone  * When iPhone has tappable text, several invisible copies of the same text are laid underneath (laid out only up to it, and only up to its end), to measure which lines and which run it is on.
 */
export function SelSpans<S extends Span>({ spans, style, render, box, accessibilityRole, tapOf }: { spans: S[]; style: StyleProp<TextStyle>; render: (list: S[]) => React.ReactNode; box?: StyleProp<ViewStyle>; accessibilityRole?: 'header'; tapOf?: (s: S) => { key: string; run: () => void } | undefined }) {
  const writing = useContext(StillWriting);
  const act = useCallback((s: S) => (tapOf ? tapOf(s) : s.href ? { key: s.href, run: () => void Linking.openURL(s.href!) } : undefined), [tapOf]);
  const taps = useMemo(() => tapRanges(spans, (s) => act(s)?.key), [spans, act]);
  const sig = useMemo(() => spans.map((s) => `${s.text}\u0001${act(s)?.key ?? ''}`).join('\u0000'), [spans, act]);
  const [lay, setLay] = useState<{ sig: string; map: Record<string, Line[]> }>({ sig, map: {} });
  const map = lay.sig === sig ? lay.map : {};
  const keep = useCallback(
    (key: string, lines: TextLayoutLine[]) => {
      const got = lines.map((l) => ({ x: l.x, y: l.y, width: l.width, height: l.height }));
      setLay((prev) => {
        const old = prev.sig === sig ? prev.map : {};
        if (JSON.stringify(old[key]) === JSON.stringify(got)) return prev;
        return { sig, map: { ...old, [key]: got } };
      });
    },
    [sig],
  );
  if (Platform.OS !== 'ios' || !taps.length || writing) return <SelText style={style} box={box} accessibilityRole={accessibilityRole}>{render(spans)}</SelText>;
  const tap = (p: { x: number; y: number }) => {
    for (let k = 0; k < taps.length; k++) {
      const r = taps[k];
      const endLines = map[`${k}b`];
      const startLines = r.from ? map[`${k}a`] : [];
      if (!endLines || !startLines) continue;
      if (hit(linkBoxes(edgeOf(startLines), edgeOf(endLines), endLines), p)) {
        act(spans[r.at])?.run();
        return;
      }
    }
  };
  return (
    <View style={box}>
      <SelText style={style} onTap={tap} accessibilityRole={accessibilityRole}>{render(spans)}</SelText>
      <View pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={styles.ghost}>
        {taps.flatMap((r, k) =>
          ([['a', r.from], ['b', r.to]] as const)
            .filter(([, n]) => n > 0)
            .map(([side, n]) => (
              <Text key={`${k}${side}`} style={[style, styles.ghostText]} onTextLayout={(e) => keep(`${k}${side}`, e.nativeEvent.lines)}>
                {render(cutSpans(spans, n))}
              </Text>
            )),
        )}
      </View>
    </View>
  );
}

const RESET: TextStyle = { padding: 0, paddingTop: 0, paddingBottom: 0, margin: 0 };

const styles = StyleSheet.create({
  ghost: { position: 'absolute', left: 0, right: 0, top: 0, opacity: 0 },
  ghostText: { position: 'absolute', left: 0, right: 0, top: 0 },
});
