// Laid-out Claude text (how it is split is in md.ts). Text fills the whole line, small headings are only slightly heavier than body; code and tables sit in a light block, spread out in full, no horizontal scroll.
// Text selection (replaces the old long-press menu): the text of each block is selected in place by long press (Selectable.tsx), bold, inline code, links and headings display as before,
// links open on tap as before; a code block has a small copy button at the top right. Copying a whole turn is under each turn (ReplyActions in Copyable.tsx).
// Run: when the conversation page passes onRun, code blocks marked as a command and only one line long, and code written as "! command", carry a "Run"
// (which ones carry it is in runnable.ts). The same command carries only one in one reply, at the place it first appears, worked out with runPlan before drawing so it is the same however many times it is drawn. The inline "Run" is a piece of text:
// on iPhone the text is in the in-place-selectable text view where <Text onPress> does not work, so like links it relies on SelSpans' tapOf to work out where was tapped.
// Tapping does not ask again and ticks at once; how it is sent and what is said when it cannot be sent are the same as sending a sentence, handled by the conversation page.
import React, { memo, useCallback, useMemo, useState } from 'react';
import { Linking, Pressable, StyleSheet, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { useTheme } from '../theme/ThemeProvider';
import { CopyButton } from './Copyable';
import { MONO } from './kit';
import { haptic, Sym } from './native';
import { runPlan } from './runnable.ts';
import { parse, type Block, type Span } from './md.ts';
import { SelSpans, SelText, StillWriting } from './Selectable';

/** A piece of text; dim: a column name written before the content in a table, greyer; run: the inline "Run" piece, tapping runs this command */
type Piece = Span & { dim?: true; run?: string };

/** A code block shows a few lines first; tap to spread out the rest */
const CODE_LINES = 12;

export const Markdown = memo(function Markdown({ text, size = 17, onRun, writing }: { text: string; size?: number; onRun?: (command: string) => void; /** this text is still being written (appearing as it goes): not selectable yet, see StillWriting */ writing?: boolean }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const blocks = useMemo(() => parse(text), [text]);
  const lh = Math.round(size * 1.53);
  const well = t.bg === '#000000' ? '#1C1C1E' : '#FFFFFF';
  // work out first where "Run" goes (the same command carries only one, at its first appearance), and look it up by position when drawing
  const plan = useMemo(() => (onRun ? runPlan(blocks) : new Map<string, string>()), [blocks, onRun]);
  // a command tapped inline: ticks at once, the same one is not run a second time
  const [sent, setSent] = useState<Set<string>>(() => new Set());
  const press = useCallback(
    (c: string) => {
      if (sent.has(c)) return;
      setSent(new Set(sent).add(c));
      haptic('done');
      onRun?.(c);
    },
    [sent, onRun],
  );
  // `at`: the position of this text (as written in runPlan); null carries no button. After an inline "! command" two pieces follow: two spaces (not tappable), and "Run"
  const withRun = (list: Piece[], at: string | null): Piece[] => {
    if (!onRun || at === null) return list;
    const out: Piece[] = [];
    list.forEach((s, i) => {
      out.push(s);
      const c = plan.get(`${at}:${i}`);
      if (c) out.push({ text: '  ' }, { text: sent.has(c) ? `✓ ${tr('detail.runSentShort')}` : tr('detail.run'), run: c });
    });
    return out;
  };
  const tapOf = useCallback(
    (s: Piece) => (s.run ? { key: `run:${s.run}`, run: () => press(s.run!) } : s.href ? { key: s.href, run: () => void Linking.openURL(s.href!) } : undefined),
    [press],
  );
  const taps = onRun ? tapOf : undefined;
  const spans = (list: Piece[]) =>
    list.map((s, i) => (
      <Text
        key={i}
        onPress={s.run ? () => press(s.run!) : s.href ? () => void Linking.openURL(s.href!) : undefined}
        accessibilityRole={s.run ? 'button' : s.href ? 'link' : undefined}
        accessibilityLabel={s.run ? tr(sent.has(s.run) ? 'detail.runSent' : 'detail.runLabel', { command: s.run }) : undefined}
        style={[
          s.bold ? { fontWeight: '700' } : null,
          s.italic ? { fontStyle: 'italic' } : null,
          s.code ? { fontFamily: MONO, fontSize: size - 2 } : null,
          s.href ? { color: t.accentText } : s.dim ? { color: t.textSub } : null,
          s.run ? { color: sent.has(s.run) ? t.textSub : t.accentText, fontSize: size - 2, fontWeight: '600' } : null,
        ]}
      >
        {s.text}
      </Text>
    ));
  const body = { color: t.text, fontSize: size, lineHeight: lh };
  return (
    <StillWriting.Provider value={!!writing}>
    <View>
      {blocks.map((b, i) => (
        <View key={i} style={{ marginTop: i ? gap(blocks[i - 1], b) : 0 }}>
          {b.kind === 'p' ? (
            <SelSpans spans={withRun(b.spans, `${i}`)} style={body} render={spans} tapOf={taps} />
          ) : b.kind === 'h' ? (
            <SelSpans accessibilityRole="header" spans={withRun(b.spans, `${i}`)} style={[body, { fontWeight: '700', fontSize: b.level <= 2 ? size + 2 : size }]} render={spans} tapOf={taps} />
          ) : b.kind === 'li' ? (
            <View style={{ flexDirection: 'row', paddingLeft: b.depth * 18 }}>
              <Text style={[body, styles.mark, b.mark === '•' ? null : { minWidth: 24 }, { color: t.textSub }]}>{b.mark}</Text>
              <SelSpans spans={withRun(b.spans, `${i}`)} style={body} box={styles.flex} render={spans} tapOf={taps} />
            </View>
          ) : b.kind === 'quote' ? (
            <View style={{ flexDirection: 'row', gap: 12 }}>
              <View style={{ width: 3, borderRadius: 1.5, backgroundColor: t.chevron }} />
              <SelSpans spans={withRun(b.spans, `${i}`)} style={[body, { color: t.textSub }]} box={styles.flex} render={spans} tapOf={taps} />
            </View>
          ) : b.kind === 'code' ? (
            <Code text={b.text} bg={well} run={plan.get(`${i}`) ?? null} onRun={onRun} />
          ) : b.kind === 'table' ? (
            // the phone is narrow, no grid: one group per line, the first cell heavier, the rest written as "column name  content"; the column name is written on every line, its "Run" is carried only on the first line where it is written
            <View style={[styles.well, { backgroundColor: well, paddingVertical: 2 }]}>
              {b.rows.map((r, j) => (
                <View key={j} style={[{ paddingVertical: 11, gap: 3 }, j ? { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: t.separator } : null]}>
                  {r.map((c, k) =>
                    c.length ? (
                      <SelSpans
                        key={k}
                        spans={
                          k && b.head[k]?.length
                            ? [
                                ...withRun(b.head[k], j === b.rows.findIndex((x) => x[k]?.length) ? `${i}:h${k}` : null).map((x): Piece => (x.run ? x : { ...x, dim: true })),
                                { text: '  ', dim: true },
                                ...withRun(c, `${i}:r${j}:c${k}`),
                              ]
                            : withRun(c, `${i}:r${j}:c${k}`)
                        }
                        style={{ color: k ? t.textBody : t.text, fontSize: k ? 15 : 16, lineHeight: 22, fontWeight: k ? '400' : '600' }}
                        render={spans}
                        tapOf={taps}
                      />
                    ) : null,
                  )}
                </View>
              ))}
            </View>
          ) : (
            <View style={{ height: StyleSheet.hairlineWidth, backgroundColor: t.chevron, marginVertical: 4 }} />
          )}
        </View>
      ))}
    </View>
    </StillWriting.Provider>
  );
});

/** Gap between two blocks: items in a list are close together, with more space above a small heading */
const gap = (a: Block, b: Block) => (b.kind === 'h' ? 20 : a.kind === 'h' ? 8 : a.kind === 'li' && b.kind === 'li' ? 7 : 13);

function RunButton({ command, onRun }: { command: string; onRun: (command: string) => void }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const [sent, setSent] = useState(false);
  const press = () => {
    if (sent) return;
    setSent(true);
    haptic('done');
    onRun(command);
  };
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={tr(sent ? 'detail.runSent' : 'detail.runLabel', { command })}
      accessibilityState={{ disabled: sent }}
      hitSlop={8}
      onPress={press}
      style={[styles.run, { backgroundColor: t.secondary }]}
    >
      <Sym name={sent ? 'checkmark' : 'play.fill'} else={sent ? 'checkTiny' : 'command'} size={11} weight="semibold" color={sent ? t.textSub : t.text} />
      <Text style={{ color: sent ? t.textSub : t.text, fontSize: 14, fontWeight: '600' }}>{tr(sent ? 'detail.runSentShort' : 'detail.run')}</Text>
    </Pressable>
  );
}

function Code({ text, bg, run, onRun }: { text: string; bg: string; run?: string | null; onRun?: (command: string) => void }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const [all, setAll] = useState(false);
  const long = text.split('\n').length > CODE_LINES + 2;
  return (
    <View style={[styles.well, { backgroundColor: bg, paddingVertical: 12, gap: 8 }]}>
      {/* small copy button at the top right: it copies the whole block, not just the visible lines. The text leaves a strip on the right for it */}
      <CopyButton text={text} color={t.textSub} style={styles.codeCopy} />
      <SelText lines={long && !all ? CODE_LINES : undefined} style={{ color: t.textBody, fontFamily: MONO, fontSize: 13, lineHeight: 19, paddingRight: 26 }}>{text}</SelText>
      {long ? (
        <Pressable accessibilityRole="button" accessibilityState={{ expanded: all }} hitSlop={8} onPress={() => setAll((x) => !x)}>
          <Text style={{ color: t.textSub, fontSize: 14, fontWeight: '600' }}>{tr(all ? 'pane.mergeLess' : 'pane.mergeMore')}</Text>
        </Pressable>
      ) : null}
      {/* a command on only one line: "Run" is on the line under the command, right-aligned, so it does not fight the command for width */}
      {run && onRun ? (
        <View style={{ alignItems: 'flex-end' }}>
          <RunButton command={run} onRun={onRun} />
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  mark: { minWidth: 18 },
  flex: { flex: 1 },
  well: { borderRadius: 16, borderCurve: 'continuous', paddingHorizontal: 14 },
  codeCopy: { position: 'absolute', top: 6, right: 6, zIndex: 1 },
  run: { flexDirection: 'row', alignItems: 'center', gap: 5, minHeight: 30, paddingHorizontal: 12, borderRadius: 15, borderCurve: 'continuous' },
});
