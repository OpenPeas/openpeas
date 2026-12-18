// Two cards the clone gives out that can be saved as images and sent: the score after finishing a quiz, and 'What I talked about with {owner}'s clone'.
// The look follows the two web ones (score and recap in services/account/src/web/pages/assets/view.js). The image is drawn on this phone, not via the server:
// an SVG (text, whose clone it is, QR code) is placed off-screen, and only turned into a PNG when 'Save as image' is tapped: iPhone opens the system share sheet (with 'Save Image'), Android writes to the Pictures folder [not tested on Android].
import React, { useRef, useState } from 'react';
import { Platform, Share, StyleSheet, Text, View } from 'react-native';
import Svg, { Path, Rect, Text as SvgText } from 'react-native-svg';
import * as RNFS from '@dr.pogodin/react-native-fs';
import { useTranslation } from 'react-i18next';
import { useTheme } from '../../theme/ThemeProvider';
import { txt } from '../../theme/tokens';
import { noOrphan } from '../../ui/fmt.ts';
import { PillButton } from '../../ui/kit';
import { qrPath, QrCode } from '../../ui/QrCode';
import { wrapLines, type RecapCard, type ScoreCard } from '../../people/cloneCard.ts';

const W = 720;
const PAD = 56;
/** The saved card: title, big text or a few lines, a line at the bottom '{owner}'s clone' and a QR code. White background and black text, also in dark mode */
const Picture = React.forwardRef<Svg, { title: string; big?: string; lines: string[]; sign: string; url?: string }>(function Picture({ title, big, lines, sign, url }, ref) {
  const rows: { text: string; size: number; bold?: boolean; gap: number }[] = [
    ...wrapLines(title, 18).map((text, i) => ({ text, size: 34, bold: true, gap: i ? 46 : 0 })),
    ...(big ? [{ text: big, size: 60, bold: true, gap: 100 }] : []),
    ...lines.flatMap((x, n) => wrapLines(x, 22).map((text, i) => ({ text, size: 27, gap: i ? 38 : n ? 54 : 68 }))),
  ];
  let y = PAD + 34;
  const placed = rows.map((r) => ({ ...r, y: (y += r.gap) }));
  const foot = Math.max(y + 60, PAD + 120);
  const code = 150;
  const height = foot + code + PAD;
  return (
    <Svg ref={ref} width={W} height={height} viewBox={`0 0 ${W} ${height}`}>
      <Rect x={0} y={0} width={W} height={height} fill="#FFFFFF" />
      {placed.map((r, i) => (
        <SvgText key={i} x={PAD} y={r.y} fontSize={r.size} fontWeight={r.bold ? '700' : '400'} fill="#1C1C1E">
          {r.text}
        </SvgText>
      ))}
      <SvgText x={PAD} y={foot + code / 2 + 10} fontSize={27} fontWeight="600" fill="#1C1C1E">
        {sign}
      </SvgText>
      {url ? <Path d={qrPath(url, W - PAD - code, foot, code)} fill="#000000" /> : null}
    </Svg>
  );
});

function Save({ children, label, left }: { /** the off-screen image */ children: (ref: React.RefObject<Svg | null>) => React.ReactNode; label: string; left?: React.ReactNode }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const ref = useRef<Svg>(null);
  const [state, setState] = useState<null | 'busy' | 'saved' | 'failed'>(null);
  const save = () => {
    const svg = ref.current as unknown as { toDataURL?: (cb: (b64: string) => void) => void } | null;
    if (!svg?.toDataURL) return setState('failed');
    setState('busy');
    svg.toDataURL(async (b64) => {
      try {
        if (Platform.OS === 'ios') {
          const path = `${RNFS.CachesDirectoryPath}/couchship-clone.png`;
          await RNFS.writeFile(path, b64, 'base64');
          await Share.share({ url: `file://${path}` });
          setState(null);
        } else {
          const path = `${RNFS.PicturesDirectoryPath ?? RNFS.DownloadDirectoryPath}/OpenPeas-${Date.now()}.png`;
          await RNFS.writeFile(path, b64, 'base64');
          await RNFS.scanFile(path).catch(() => null);
          setState('saved');
        }
      } catch {
        setState('failed');
      }
    });
  };
  return (
    <>
      <View style={styles.away} accessibilityElementsHidden importantForAccessibility="no-hide-descendants" pointerEvents="none">
        {children(ref)}
      </View>
      <View style={styles.buttons}>
        {left}
        <PillButton tight label={state === 'saved' ? tr('myCode.saved') : label} status={state === 'busy' ? 'busy' : state === 'saved' ? 'done' : undefined} onPress={save} style={{ flex: 1 }} />
      </View>
      {state === 'failed' ? <Text accessibilityLiveRegion="polite" style={{ color: t.redText, fontSize: 13, lineHeight: 18 }}>{tr('myCode.saveFailed')}</Text> : null}
    </>
  );
}

/** After finishing a quiz: how many right, how many in total, one comment; the copy my clone sent out (mine) has no button */
export function Score({ c, name, mine, live, onAgain }: { c: ScoreCard; name: string; mine?: boolean; live: boolean; onAgain: () => void }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  return (
    <>
      <Text style={{ color: t.text, fontSize: 22, lineHeight: 28, fontWeight: '700' }}>{tr(mine ? 'clone.quizGot' : 'clone.quizScore', { n: c.score })}</Text>
      {c.total ? <Text style={[styles.small, { color: t.textSub }]}>{tr('clone.quizOf', { n: c.total })}</Text> : null}
      {c.note ? <Text lineBreakStrategyIOS="standard" style={[txt.body, { color: t.textBody }]}>{noOrphan(c.note)}</Text> : null}
      {mine ? null : (
        <Save label={tr('myCode.save')} left={live ? <PillButton tight label={tr('clone.quizAgain')} onPress={onAgain} style={{ flex: 1 }} /> : undefined}>
          {(ref) => <Picture ref={ref} title={tr('clone.quizImage', { name })} big={tr('clone.quizGot', { n: c.score })} lines={[c.total ? tr('clone.quizOf', { n: c.total }) : '', c.note].filter(Boolean)} sign={tr('clone.cloneOf', { name })} />}
        </Save>
      )}
    </>
  );
}

/** The card given after a chat: at most three lines, with the owner's clone and QR code at bottom right */
export function Recap({ c, name, mine }: { c: RecapCard; name: string; mine?: boolean }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const title = mine ? c.title : tr('clone.recapTitle', { name });
  const sign = mine ? '' : tr('clone.cloneOf', { name });
  return (
    <>
      <Text style={{ color: t.text, fontSize: 17, lineHeight: 22, fontWeight: '600' }}>{title}</Text>
      {c.items.map((x, i) => (
        <View key={i} style={{ flexDirection: 'row', gap: 8 }}>
          <Text style={{ color: t.textSub, fontSize: 16, lineHeight: 22 }}>•</Text>
          <Text style={{ flex: 1, color: t.text, fontSize: 16, lineHeight: 22 }}>{x}</Text>
        </View>
      ))}
      {mine ? null : (
        <>
          <View style={styles.sign}>
            <Text style={[styles.small, { flex: 1, color: t.textSub, textAlign: 'right' }]}>{sign}</Text>
            {c.url ? (
              <View style={styles.code}>
                <QrCode value={c.url} size={64} label={sign} />
              </View>
            ) : null}
          </View>
          <Save label={tr('myCode.save')}>{(ref) => <Picture ref={ref} title={title} lines={c.items} sign={sign} url={c.url} />}</Save>
        </>
      )}
    </>
  );
}

const styles = StyleSheet.create({
  small: { fontSize: 13, lineHeight: 18 },
  // drawn off-screen: invisible and takes no space; only turned into an image when 'Save as image' is tapped
  away: { position: 'absolute', left: -4000, top: 0 },
  buttons: { flexDirection: 'row', gap: 8, marginTop: 4 },
  sign: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  code: { borderRadius: 8, borderCurve: 'continuous', overflow: 'hidden' },
});
