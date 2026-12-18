// Images pending to send above the composer: no file names, a row of square thumbnails (about as big as in Messages),
// a small x at the top right deletes; tap to view fullscreen, swipe left/right for others, deleting works there too. Video thumbnails show a play mark and duration; non-image files still show the file name.
// Same for the new-task page and the conversation page; if a row is full it wraps to the next line, no scrolling inside the box (no scroll bar in the box).
import React, { useEffect, useRef, useState } from 'react';
import { Image, Modal, Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTranslation } from 'react-i18next';
import { Drop } from '../../ui/gel';
import { Sym } from '../../ui/native';
import { useTheme } from '../../theme/ThemeProvider';
import type { Picked } from '../../sync/upload.ts';

const SIDE = 64;

/** Video duration "0:12" */
export function clock(s: number | undefined): string {
  if (!s || !Number.isFinite(s)) return '';
  const n = Math.round(s);
  return `${Math.floor(n / 60)}:${String(n % 60).padStart(2, '0')}`;
}

type Props = {
  files: Picked[];
  onRemove: (f: Picked) => void;
  /** Mark at the bottom right of a thumbnail (conversation page: thin ring while uploading, red dot if upload failed); not given on the new-task page */
  mark?: (f: Picked) => React.ReactNode;
  disabled?: boolean;
  style?: object;
};

export function PickedStrip({ files, onRemove, mark, disabled, style }: Props) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const [open, setOpen] = useState<number | null>(null);
  const seen = files.filter((f) => f.kind !== 'file');
  if (!files.length) return null;
  return (
    <View style={[styles.row, style]}>
      {files.map((f) => {
        const i = seen.indexOf(f);
        return f.kind === 'file' ? (
          <View key={f.uri} style={[styles.file, { backgroundColor: t.secondary }]}>
            <Sym name="doc" else="file" size={14} weight="regular" color={t.textBody} />
            <Text numberOfLines={1} ellipsizeMode="middle" style={{ color: t.text, fontSize: 15, flexShrink: 1 }}>{f.name}</Text>
            {mark?.(f)}
            <Pressable accessibilityRole="button" accessibilityLabel={tr('newtask.removeFile', { name: f.name })} disabled={disabled} hitSlop={12} onPress={() => onRemove(f)}>
              <Sym name="xmark.circle.fill" else="closeSmall" size={16} color={t.textFaint} />
            </Pressable>
          </View>
        ) : (
          <View key={f.uri} style={styles.cell}>
            <Pressable accessibilityRole="imagebutton" accessibilityLabel={tr(f.kind === 'video' ? 'picked.openVideo' : 'picked.open')} onPress={() => setOpen(i)}>
              {f.kind === 'image' ? (
                <Image source={{ uri: f.uri }} style={[styles.thumb, { borderColor: t.separator }]} resizeMode="cover" accessibilityIgnoresInvertColors />
              ) : (
                <View style={[styles.thumb, styles.video, { borderColor: t.separator }]}>
                  <Sym name="play.fill" else="arrowRight" size={18} color="#FFFFFF" />
                </View>
              )}
              {f.kind === 'video' && f.durationS ? <Text style={styles.dur}>{clock(f.durationS)}</Text> : null}
            </Pressable>
            {mark ? (
              <View pointerEvents="none" style={styles.mark}>
                {mark(f)}
              </View>
            ) : null}
            {/* The small x sits in the corner with an enlarged hit area, to avoid deleting by mistake when tapping the image */}
            <Pressable accessibilityRole="button" accessibilityLabel={tr('picked.remove')} disabled={disabled} hitSlop={8} onPress={() => onRemove(f)} style={styles.x}>
              <View style={[styles.xDot, { backgroundColor: t.card }]}>
                <Sym name="xmark.circle.fill" else="closeSmall" size={20} color={t.textSub} />
              </View>
            </Pressable>
          </View>
        );
      })}
      <Viewer
        items={seen}
        at={open}
        onClose={() => setOpen(null)}
        onRemove={(f) => {
          const left = seen.length - 1;
          if (!left) setOpen(null);
          else setOpen((x) => (x === null ? null : Math.min(x, left - 1)));
          onRemove(f);
        }}
      />
    </View>
  );
}

/** Fullscreen viewer: swipe left/right for others, pinch to zoom; "Remove this one" at the bottom. */
function Viewer({ items, at, onClose, onRemove }: { items: Picked[]; at: number | null; onClose: () => void; onRemove: (f: Picked) => void }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const insets = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();
  const [page, setPage] = useState(at ?? 0);
  const ref = useRef<ScrollView>(null);
  // On open, stays on the tapped one; after deleting one, stays on the one after it (if the last one is deleted, stays on the new last one)
  useEffect(() => {
    if (at === null) return;
    setPage(at);
    requestAnimationFrame(() => ref.current?.scrollTo({ x: at * width, animated: false }));
  }, [at, width]);
  const cur = items[Math.min(page, items.length - 1)];
  return (
    <Modal visible={at !== null && items.length > 0} transparent animationType="fade" onRequestClose={onClose} supportedOrientations={['portrait', 'landscape']}>
      <View style={styles.full}>
        <ScrollView
          ref={ref}
          horizontal
          pagingEnabled
          showsHorizontalScrollIndicator={false}
          onMomentumScrollEnd={(e) => setPage(Math.round(e.nativeEvent.contentOffset.x / width))}
          contentOffset={{ x: (at ?? 0) * width, y: 0 }}
        >
          {items.map((f) => (
            <ScrollView key={f.uri} style={{ width, height }} maximumZoomScale={f.kind === 'image' ? 4 : 1} centerContent showsVerticalScrollIndicator={false} showsHorizontalScrollIndicator={false} contentContainerStyle={{ flexGrow: 1, justifyContent: 'center', alignItems: 'center' }}>
              {f.kind === 'image' ? (
                <Image source={{ uri: f.uri }} style={{ width, height: height * 0.8 }} resizeMode="contain" accessibilityIgnoresInvertColors />
              ) : (
                <View style={{ alignItems: 'center', gap: 10 }}>
                  <Sym name="play.rectangle.fill" else="arrowRight" size={56} color="#FFFFFF" />
                  <Text style={{ color: '#FFFFFF', fontSize: 15 }}>{[f.name, clock(f.durationS)].filter(Boolean).join(' · ')}</Text>
                </View>
              )}
            </ScrollView>
          ))}
        </ScrollView>
        {items.length > 1 ? <Text style={[styles.count, { top: insets.top + 16 }]}>{`${Math.min(page, items.length - 1) + 1} / ${items.length}`}</Text> : null}
        <Drop height={44} say={tr('detail.pictureClose')} onPress={onClose} style={{ position: 'absolute', top: insets.top + 5, right: 16, width: 44 }} icon={<Sym name="xmark" else="closeSmall" size={16} color={t.text} />} />
        {cur ? (
          <Drop
            height={44}
            label={tr('picked.remove')}
            onPress={() => onRemove(cur)}
            style={{ position: 'absolute', bottom: insets.bottom + 16, alignSelf: 'center', paddingHorizontal: 18 }}
            icon={<Sym name="trash" else="dismiss" size={15} color={t.redText} />}
          />
        ) : null}
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, alignItems: 'center' },
  cell: { width: SIDE, height: SIDE, marginTop: 6, marginRight: 4 },
  thumb: { width: SIDE, height: SIDE, borderRadius: 12, borderCurve: 'continuous', borderWidth: StyleSheet.hairlineWidth },
  video: { backgroundColor: '#1C1C1E', alignItems: 'center', justifyContent: 'center' },
  dur: { position: 'absolute', left: 6, bottom: 3, color: '#FFFFFF', fontSize: 13, fontWeight: '600', textShadowColor: 'rgba(0,0,0,0.6)', textShadowRadius: 2 },
  mark: { position: 'absolute', right: 4, bottom: 4 },
  x: { position: 'absolute', top: -7, right: -7 },
  xDot: { width: 20, height: 20, borderRadius: 10, alignItems: 'center', justifyContent: 'center' },
  file: { flexDirection: 'row', alignItems: 'center', gap: 6, maxWidth: '100%', minHeight: 36, paddingHorizontal: 10, borderRadius: 14, borderCurve: 'continuous' },
  full: { flex: 1, backgroundColor: 'rgba(0,0,0,0.96)' },
  count: { position: 'absolute', alignSelf: 'center', color: '#FFFFFF', fontSize: 15, fontWeight: '600' },
});
