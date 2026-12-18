// Images in the conversation (images and task.image): pasted on the computer, or sent from the phone.
// The preview is requested from that computer on demand when the detail page opens (long edge from 600, no more than 30 KB); tap to view the original fullscreen; if the computer did not keep it, show one line.
// Images this phone just sent use the local copy directly (it used to show only "[file name]", so you could not see your own image).

import React, { useEffect, useState } from 'react';
import { Image, Modal, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTranslation } from 'react-i18next';
import { Drop } from '../../ui/gel';
import { Sym } from '../../ui/native';
import { useTheme } from '../../theme/ThemeProvider';
import { sync, useSyncPick, useTaskImage } from '../../sync/store.ts';
import { cachedFull, fullImageState, markLoading, onFullImage } from '../../sync/fullImage.ts';
import type { DetailImage } from '../../sync/ledger.ts';
import { knownRatio, ratioOf, rememberRatio } from './picRatio.ts';

export function Pictures({ taskQid, images, align }: { taskQid: string; images: DetailImage[]; align: 'flex-start' | 'flex-end' }) {
  return (
    <View style={[styles.row, { justifyContent: align }]}>
      {images.map((im) => (
        <Thumb key={im.id} taskQid={taskQid} image={im} />
      ))}
    </View>
  );
}

function Thumb({ taskQid, image }: { taskQid: string; image: DetailImage }) {
  const { t: tr } = useTranslation();
  const s = useSyncPick((v) => ({ relayUp: v.relayUp }));
  const got = useTaskImage(taskQid, image.id);
  // If never requested, request once; after connecting to the relay, request again if no reply yet
  useEffect(() => {
    if (!got && s.relayUp) sync.requestImage(taskQid, image.id);
  }, [got, s.relayUp, taskQid, image.id]);
  const label = image.name ?? tr('detail.picture');
  if (!got?.ok) return <NoPicture text={got ? tr('detail.pictureMissing') : tr('detail.pictureLoading')} />;
  return <Picture uri={got.uri} label={label} full={{ taskQid, imageId: image.id }} />;
}

/** The fullscreen one: if seen before, use the original stored on the phone; otherwise show the preview first, request the original from the computer meanwhile, and swap it in when it arrives. */
function useFullUri(open: boolean, full: { taskQid: string; imageId: string } | undefined): string | null {
  const [, setTick] = useState(0);
  useEffect(() => onFullImage(() => setTick((x) => x + 1)), []);
  const taskQid = full?.taskQid;
  const imageId = full?.imageId;
  useEffect(() => {
    if (!open || !taskQid || !imageId) return;
    void cachedFull(imageId).then((hit) => {
      if (hit) return setTick((x) => x + 1);
      if (markLoading(imageId)) sync.requestImageFull(taskQid, imageId);
    });
  }, [open, taskQid, imageId]);
  if (!full) return null;
  const st = fullImageState(full.imageId);
  return st?.kind === 'ready' ? st.uri : null;
}

/** Images not yet fetched, or not kept on the computer: a light block with one line (no file name). */
export function NoPicture({ text }: { text: string }) {
  const t = useTheme();
  return (
    <View accessible accessibilityLabel={text} style={[styles.box, { backgroundColor: t.secondary }]}>
      <Sym name="photo" else="photo" size={18} weight="regular" color={t.textSub} />
      <Text numberOfLines={2} style={[styles.boxText, { color: t.textSub }]}>{text}</Text>
    </View>
  );
}

/** One thumbnail, tap to open fullscreen (pinch to zoom). Just-sent local ones use the local image directly; the computer's copy uses the requested preview. */
export function Picture({ uri, label, full }: { uri: string; label: string; full?: { taskQid: string; imageId: string } }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const insets = useSafeAreaInsets();
  const [open, setOpen] = useState(false);
  // Opening a computer image fullscreen: swap in the original when it arrives, no blur; a just-sent local one is already the original
  const bigUri = useFullUri(open, full) ?? uri;
  // The measured aspect ratio is remembered and used directly when laid out again (picRatio.ts)
  const [ratio, setRatio] = useState(() => ratioOf(uri));
  useEffect(() => {
    const known = knownRatio(uri);
    if (known) return setRatio(known);
    Image.getSize(uri, (w, h) => w > 0 && h > 0 && setRatio(rememberRatio(uri, w / h)), () => {});
  }, [uri]);
  const w = ratio >= 1 ? 200 : Math.max(90, 150 * ratio);
  return (
    <>
      <Pressable accessibilityRole="imagebutton" accessibilityLabel={label} onPress={() => setOpen(true)}>
        <Image source={{ uri }} style={[styles.thumb, { width: w, aspectRatio: ratio, borderColor: t.separator }]} resizeMode="cover" />
      </Pressable>
      <Modal visible={open} transparent animationType="fade" onRequestClose={() => setOpen(false)}>
        <View style={styles.full}>
          {/* Pinch to zoom; tap the image or the top right to close */}
          <ScrollView maximumZoomScale={4} centerContent showsHorizontalScrollIndicator={false} showsVerticalScrollIndicator={false} contentContainerStyle={{ flexGrow: 1, justifyContent: 'center' }}>
            <Pressable accessibilityRole="imagebutton" accessibilityLabel={label} onPress={() => setOpen(false)}>
              <Image source={{ uri: bigUri }} style={{ width: '100%', aspectRatio: ratio }} resizeMode="contain" fadeDuration={150} />
            </Pressable>
          </ScrollView>
          <Drop height={44} say={tr('detail.pictureClose')} onPress={() => setOpen(false)} style={{ position: 'absolute', top: insets.top + 5, right: 16, width: 44 }} icon={<Sym name="xmark" else="closeSmall" size={16} color={t.text} />} />
        </View>
      </Modal>
    </>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  box: { width: 150, height: 96, borderRadius: 18, borderCurve: 'continuous', alignItems: 'center', justifyContent: 'center', gap: 4, padding: 10 },
  boxText: { fontSize: 13, lineHeight: 17, textAlign: 'center' },
  thumb: { borderRadius: 18, borderCurve: 'continuous', borderWidth: StyleSheet.hairlineWidth, maxHeight: 220 },
  full: { flex: 1, backgroundColor: 'rgba(0,0,0,0.94)' },
});
