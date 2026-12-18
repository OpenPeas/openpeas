// The card for my QR code (redone: the old one was too rough; it should be easy to save and have a link to copy):
// avatar, name, email on top, the QR code in the middle, 'Save image' and 'Copy link' below. The empty contacts page and the 'My QR code' page use the same card.
// What is saved is a full name-card image (avatar, name, email, code), not just a code, so that whoever receives it can tell who it is.
// The code on the card is the in-person scan kind (works even with 'anyone who knows my ID can add me' turned off); for someone with an ID, the saved image uses the ID-link kind instead (the image gets forwarded and must not bypass that switch; unified ID).
import React, { useEffect, useRef, useState } from 'react';
import { NativeModules, Platform, Pressable, Share, StyleSheet, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import Svg, { Circle, ClipPath, Defs, Image as SvgImage, Path, Rect, Text as SvgText } from 'react-native-svg';
import * as RNFS from '@dr.pogodin/react-native-fs';
import { useScheme, useTheme } from '../../theme/ThemeProvider';
import { light } from '../../theme/tokens';
import { noOrphan } from '../../ui/fmt.ts';
import { cardStyle, PillButton } from '../../ui/kit';
import { copyText, haptic } from '../../ui/native';
import { Avatar } from '../../ui/Avatar';
import { RoundQr, roundQr } from '../../ui/QrCode';
import { myCodeUrl, usePeople } from '../../people/store.ts';
import { myLink } from '../../people/qr.ts';

/** The code is always drawn dark on white (also in dark mode), otherwise some cameras cannot scan it */
const INK = light.text;
const HOLD_MS = 1600;
/** In dark mode, how much extra white there is around the code */
const DARK_PAD = 16;

export function MyCodeCard({ side, onPress }: { /** export function MyCodeCard({ side, onPress }: { /** side length of the code */ side: number; /** tap the code: enlarge to a full page */ onPress?: () => void }) {
  const t = useTheme();
  const dark = useScheme() === 'dark';
  const { t: tr } = useTranslation();
  const s = usePeople();
  const code = myCodeUrl(s);
  // with an ID (the name is the web address): copy and the saved image both use the ID link, and do not hand out the in-person code (it keeps working with 'anyone who knows my ID can add me' off)
  const link = myLink(code, s.myId?.name ?? s.data.clone?.page ?? null);
  const name = s.data.me?.name ?? '';
  const ref = useRef<Svg>(null);
  const [saved, setSaved] = useState<null | 'busy' | 'done' | 'failed'>(null);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (saved !== 'done' && !copied) return;
    const timer = setTimeout(() => (setSaved((x) => (x === 'done' ? null : x)), setCopied(false)), HOLD_MS);
    return () => clearTimeout(timer);
  }, [saved, copied]);

  const save = () => {
    const svg = ref.current as unknown as { toDataURL?: (cb: (b64: string) => void, o?: object) => void } | null;
    if (!svg?.toDataURL) return setSaved('failed');
    setSaved('busy');
    svg.toDataURL((b64) => void keep(b64).then(setSaved, () => setSaved('failed')), Platform.OS === 'ios' ? { width: PIC_W / 3, height: PIC_H / 3 } : { width: PIC_W, height: PIC_H });
  };
  const copy = () => {
    if (!link || !copyText(link.url)) return;
    haptic('done');
    setCopied(true);
  };

  const say = tr('contacts.myCodeCard');
  const wide = side + (dark ? DARK_PAD * 2 : 0);
  return (
    <View style={[cardStyle(t), styles.card]}>
      {/* avatar's left edge lines up with the code's left edge; shows the email, not the link */}
      <View style={[styles.who, { width: wide }]}>
        <Avatar name={name} email={s.email} photo={s.data.me?.avatar} size={40} />
        <View style={{ flex: 1, minWidth: 0 }}>
          {name ? <Text numberOfLines={1} style={{ color: t.text, fontSize: 16, lineHeight: 21, fontWeight: '600' }}>{name}</Text> : null}
          {s.email ? <Text numberOfLines={2} style={{ color: t.textSub, fontSize: 13, lineHeight: 18 }}>{s.email}</Text> : null}
        </View>
      </View>
      {code ? (
        <Pressable accessibilityRole={onPress ? 'button' : 'image'} accessibilityLabel={tr('myCode.row')} disabled={!onPress} onPress={onPress} style={({ pressed }) => [styles.code, dark ? styles.onDark : null, pressed ? { opacity: 0.6 } : null]}>
          <RoundQr value={code} size={side} color={INK} />
        </Pressable>
      ) : (
        // code not obtained yet: only when really offline say 'look again when online'; when online (being fetched) show just a blank grey block, replaced by the code once it arrives
        <View style={[styles.none, { width: side, height: side, backgroundColor: t.secondary }]}>
          {s.offline ? <Text style={{ color: t.textSub, fontSize: 15, lineHeight: 21, textAlign: 'center' }}>{tr('contacts.noCode')}</Text> : null}
        </View>
      )}
      <Text style={{ color: t.textSub, fontSize: 14, lineHeight: 20, textAlign: 'center' }}>{noOrphan(say)}</Text>
      {code ? (
        <View style={styles.buttons}>
          <PillButton tight label={tr(saved === 'done' ? 'myCode.saved' : 'myCode.save')} status={saved === 'busy' || saved === 'done' ? saved : undefined} onPress={save} style={{ flex: 1 }} />
          <PillButton tight label={tr(copied ? 'myCode.copied' : 'myCode.copy')} status={copied ? 'done' : undefined} onPress={copy} style={{ flex: 1 }} />
        </View>
      ) : null}
      {saved === 'failed' ? <Text accessibilityLiveRegion="polite" style={{ color: t.redText, fontSize: 15, textAlign: 'center' }}>{tr('myCode.saveFailed')}</Text> : null}
      {code ? (
        <View style={styles.away} accessibilityElementsHidden importantForAccessibility="no-hide-descendants" pointerEvents="none">
          <Picture ref={ref} code={link?.web ? link.url : code} name={name} photo={s.data.me?.avatar} email={s.email ?? ''} say={say} />
        </View>
      ) : null}
    </View>
  );
}

/**
 * Save to Photos. On iPhone it is saved directly (PPPhotos.save, only needs the 'add photos' permission, does not read the library);
 * an old shell without this goes through the system share sheet (with 'Save Image'). Android writes to the Pictures folder and notifies the gallery [not tested on Android].
 */
async function keep(b64: string): Promise<null | 'done'> {
  if (Platform.OS === 'ios') {
    const path = `${RNFS.CachesDirectoryPath}/openpeas-code.png`;
    await RNFS.writeFile(path, b64, 'base64');
    const photos = NativeModules.PPPhotos as { save?: (path: string) => Promise<boolean> } | undefined;
    if (photos?.save && (await photos.save(path))) return haptic('done'), 'done';
    await Share.share({ url: `file://${path}` });
    return null;
  }
  const path = `${RNFS.PicturesDirectoryPath ?? RNFS.DownloadDirectoryPath}/OpenPeas-${Date.now()}.png`;
  await RNFS.writeFile(path, b64, 'base64');
  await RNFS.scanFile(path).catch(() => null);
  return 'done';
}

// how many pixels are saved; on iPhone the image is rendered at 3x the screen, so give it a third to land exactly
const PIC_W = 1080;
const PIC_H = 1440;
/** The saved card: 3:4, a white card on a light background. Always light, also in dark mode */
const Picture = React.forwardRef<Svg, { code: string; name: string; photo?: string | null; email: string; say: string }>(function Picture({ code, name, photo, email, say }, ref) {
  const qr = roundQr(code, 230, 466, 620);
  const mid = PIC_W / 2;
  return (
    <Svg ref={ref} width={PIC_W / 3} height={PIC_H / 3} viewBox={`0 0 ${PIC_W} ${PIC_H}`}>
      <Defs>
        <ClipPath id="face"><Circle cx={mid} cy={200} r={72} /></ClipPath>
      </Defs>
      <Rect x={0} y={0} width={PIC_W} height={PIC_H} fill={light.bg} />
      <Rect x={72} y={200} width={PIC_W - 144} height={1140} rx={72} fill="#FFFFFF" />
      <Circle cx={mid} cy={200} r={82} fill="#FFFFFF" />
      <Circle cx={mid} cy={200} r={72} fill={light.iconBg} />
      {photo ? (
        <SvgImage x={mid - 72} y={128} width={144} height={144} href={{ uri: `data:image/jpeg;base64,${photo}` }} preserveAspectRatio="xMidYMid slice" clipPath="url(#face)" />
      ) : (
        <SvgText x={mid} y={223} fontSize={64} fontWeight="600" fill={light.iconFg} textAnchor="middle">{[...name][0] ?? ''}</SvgText>
      )}
      <SvgText x={mid} y={346} fontSize={[...name].length > 14 ? 36 : 48} fontWeight="700" fill={INK} textAnchor="middle">{name}</SvgText>
      <SvgText x={mid} y={402} fontSize={email.length > 36 ? 26 : 34} fill={light.textSub} textAnchor="middle">{email}</SvgText>
      <Path d={qr.body} fill={INK} />
      <Path d={qr.eyes} fill={INK} fillRule="evenodd" />
      <SvgText x={mid} y={1206} fontSize={38} fill={INK} textAnchor="middle">{say}</SvgText>
    </Svg>
  );
});

const styles = StyleSheet.create({
  card: { alignItems: 'center', gap: 14, paddingTop: 18, paddingBottom: 18, paddingHorizontal: 18 },
  who: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  // in light mode the card is already white and the margin is enough white border for scanning; in dark mode the card is grey, so a white block sits under the code
  code: { marginTop: 2 },
  onDark: { backgroundColor: '#FFFFFF', borderRadius: 20, borderCurve: 'continuous', padding: DARK_PAD },
  none: { borderRadius: 20, borderCurve: 'continuous', alignItems: 'center', justifyContent: 'center', padding: 24 },
  buttons: { alignSelf: 'stretch', flexDirection: 'row', gap: 10 },
  // drawn off-screen, only turned into an image when 'Save image' is tapped
  away: { position: 'absolute', left: -4000, top: 0 },
});
