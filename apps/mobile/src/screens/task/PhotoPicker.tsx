// Custom photo picker page (the system gallery multi-select only ticked on tap and needed a long press to see the full image).
// A grid of thumbnails, 4 per row, ordered left to right and top to bottom from oldest to newest; the newest is last and the grid opens at the bottom, scrolling up goes to earlier ones
// (it used to show the newest at the top).
// Tapping a thumbnail first shows the full image fullscreen: scaled to fit the screen without cropping, black background; back, the selection circle and the bottom bar float over the image, one tap hides everything leaving only the image, another tap brings it back; swipe left/right, pinch to zoom.
// Only the circle at the top right of a thumbnail or full image selects; selected items are numbered 1, 2, 3… in selection order, at most 9 at once.
// The bottom bar is the same on both pages: "Preview" on the left (shows only the selected ones, in selection order; greyed out and untappable when none are selected), "Add (N)" on the right. No "Original" and no "Edit".
// Videos show their duration at the bottom left of the cell; the full view shows only the cover.
// When only some photos are allowed, a row at the top reads "You only let CouchShip see some photos" with "Select more"; for those not shared, it says where to go to enable them. Only used on iPhone / iPad (photosNative.ts).
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Animated, FlatList, Image, Linking, Modal, Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTheme } from '../../theme/ThemeProvider';
import { BigButton } from '../../ui/buttons';
import { Drop } from '../../ui/gel';
import { haptic, Sym } from '../../ui/native';
import { photos, type PhotoItem, type PhotoStatus } from '../../sync/photosNative';
import type { Picked } from '../../sync/upload.ts';
import { clock } from './PickedStrip';
import { addLabel, gridRows, nextOffset, pickOrder, PICK_MAX, previewList, togglePick, type GridRow } from './photoPick.ts';

const COLS = 4;
const GAP = 2;
/** How many to read at a time */
const PAGE = 120;
/** Long edge (points) of the full-size image: follows the screen's long edge, at most this much */
const PREVIEW_SIDE_MAX = 1400;

type Props = { visible: boolean; onCancel: () => void; onDone: (files: Picked[]) => void };

/** Currently viewing a full image: which ones and from which index. only: entered from the bottom bar "Preview", shows only the selected ones (fixed on entry; ones removed inside stay and can be re-tapped) */
type Viewing = { only: PhotoItem[] | null; at: number };

export function PhotoPicker({ visible, onCancel, onDone }: Props) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const side = Math.floor((width - GAP * (COLS - 1)) / COLS);
  const [status, setStatus] = useState<PhotoStatus | null>(null);
  /** Items read in, newest first (as the native side returns them) */
  const [items, setItems] = useState<PhotoItem[]>([]);
  const [total, setTotal] = useState(0);
  /** How many have been requested from native so far (unreadable images are skipped, so this is not the length of items) */
  const [fetched, setFetched] = useState(0);
  /** Whether the first page has come back (until then, don't show "No photos in the album") */
  const [ready, setReady] = useState(false);
  const [picked, setPicked] = useState<string[]>([]);
  const [view, setView] = useState<Viewing | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const loading = useRef(false);
  const at = useRef({ fetched: 0, total: 0 });
  /** Every one seen: "Preview" and the selected ones are looked up here (still found after reloading the album) */
  const known = useRef(new Map<string, PhotoItem>());

  const load = useCallback(
    async (fresh: boolean) => {
      if (loading.current) return;
      const from = fresh ? 0 : nextOffset(at.current.fetched, at.current.total);
      if (from === null) return;
      loading.current = true;
      try {
        const r = await photos.page(from, PAGE, side, fresh);
        at.current = { fetched: Math.min(r.total, from + PAGE), total: r.total };
        for (const i of r.items) known.current.set(i.id, i);
        setTotal(r.total);
        setFetched(at.current.fetched);
        setReady(true);
        setItems((x) => (fresh ? r.items : [...x, ...r.items.filter((i) => !x.some((y) => y.id === i.id))]));
      } finally {
        loading.current = false;
      }
    },
    [side],
  );

  // On open: ask once if never asked; if granted, read the last page. Clear on close so the next open starts fresh
  useEffect(() => {
    if (!visible) {
      setPicked([]);
      setView(null);
      setNote(null);
      setBusy(false);
      return;
    }
    let live = true;
    void (async () => {
      let s = await photos.status();
      if (s === 'notDetermined') s = await photos.request();
      if (!live) return;
      setStatus(s);
      if (s === 'authorized' || s === 'limited') await load(true);
    })();
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible]);

  // Rows: the bottom row comes first, for a list laid out bottom-up. Skipped unreadable ones take no cell, and rows already laid out do not shift
  const rows = useMemo(() => gridRows(items, total, COLS, fetched >= total), [items, total, fetched]);
  const indexOf = useMemo(() => new Map(items.map((x, i) => [x.id, i])), [items]);
  // Cells only redraw when what is drawn changes, so taps on the circle or thumbnail fetch the latest value from here instead of the one captured at draw time
  const now = useRef({ picked, indexOf });
  now.current = { picked, indexOf };

  const flip = useCallback(
    (id: string) => {
      const next = togglePick(now.current.picked, id);
      if (!next) {
        haptic('warn');
        setNote(tr('photos.max', { n: PICK_MAX }));
        return;
      }
      haptic('pick');
      setNote(null);
      now.current = { ...now.current, picked: next };
      setPicked(next);
    },
    [tr],
  );
  const open = useCallback((id: string) => setView({ only: null, at: now.current.indexOf.get(id) ?? 0 }), []);

  const add = async () => {
    if (!picked.length || busy) return;
    setBusy(true);
    const out: Picked[] = [];
    let missed = 0;
    for (const id of picked) {
      try {
        out.push(await photos.pick(id));
      } catch {
        missed += 1;
      }
    }
    setBusy(false);
    if (!out.length) {
      setNote(tr('photos.failed', { n: missed }));
      return;
    }
    haptic('done');
    // "Add" tapped in the full view: close the full-view layer first, then hand back. Closing both layers together leaves iOS with a blank white page (seen in the simulator)
    if (view !== null) {
      setView(null);
      await new Promise<void>((r) => setTimeout(() => r(), 350));
    }
    onDone(out);
  };

  const more = async () => {
    await photos.manageLimited();
    await load(true);
  };

  /** Bottom bar "Preview": show only the selected ones, starting from the 1st */
  const preview = () => {
    const only = previewList(picked, known.current);
    if (only.length) setView({ only, at: 0 });
  };

  // Same bottom bar on both pages. over: floats over the full image (text on black is white). When already viewing only the selected ones, "Preview" is greyed too
  const bar = (over: boolean) => (
    <View style={[styles.bar, { paddingBottom: Math.max(insets.bottom, 12) }, over ? null : { backgroundColor: t.bg, borderTopColor: t.separator, borderTopWidth: StyleSheet.hairlineWidth }]}>
      {note ? <Text style={[styles.note, { color: over ? '#FFFFFF' : t.textSub }]}>{note}</Text> : null}
      <View style={styles.barRow}>
        <TextButton label={tr('photos.preview')} color={over ? '#FFFFFF' : t.text} disabled={!picked.length || (over && !!view?.only)} onPress={preview} />
        <BigButton n={1} label={addLabel(picked.length, tr)} disabled={!picked.length} status={busy ? 'busy' : undefined} onPress={() => void add()} style={styles.add} />
      </View>
    </View>
  );

  return (
    <Modal visible={visible} animationType="slide" presentationStyle="fullScreen" onRequestClose={onCancel} supportedOrientations={['portrait', 'landscape']}>
      <View style={{ flex: 1, backgroundColor: t.bg }}>
        <View style={[styles.head, { paddingTop: insets.top + 6 }]}>
          <Pressable accessibilityRole="button" onPress={onCancel} hitSlop={12} style={styles.headSide}>
            <Text style={{ color: t.text, fontSize: 17 }}>{tr('common.cancel')}</Text>
          </Pressable>
          <Text style={[styles.title, { color: t.text }]}>{tr('photos.title')}</Text>
          <View style={styles.headSide} />
        </View>
        {status === 'limited' ? (
          <View style={[styles.limited, { backgroundColor: t.card }]}>
            <Text style={{ color: t.textSub, fontSize: 14, flex: 1 }}>{tr('photos.limited')}</Text>
            <Pressable accessibilityRole="button" onPress={() => void more()} hitSlop={10}>
              <Text style={{ color: t.accentText, fontSize: 15, fontWeight: '600' }}>{tr('photos.more')}</Text>
            </Pressable>
          </View>
        ) : null}
        {status === 'denied' ? (
          <View style={styles.center}>
            <Text style={[styles.title, { color: t.text }]}>{tr('photos.denied')}</Text>
            <Text style={{ color: t.textSub, fontSize: 15, textAlign: 'center' }}>{tr('photos.deniedBody')}</Text>
            <Drop label={tr('photos.openSettings')} onPress={() => void Linking.openSettings()} />
          </View>
        ) : status === null ? (
          <View style={styles.center}>
            <ActivityIndicator color={t.textSub} />
          </View>
        ) : rows.length === 0 ? (
          // Empty ones are not put into the reversed list (its contents are laid out bottom-up)
          <View style={styles.center}>{ready ? <Text style={[styles.empty, { color: t.textSub }]}>{tr('photos.empty')}</Text> : <ActivityIndicator color={t.textSub} />}</View>
        ) : (
          // Laid out bottom-up: the first row (newest) is at the bottom, which is where it opens; scrolling to the top reads earlier ones, appended above, and what is being viewed does not move
          <FlatList
            data={rows}
            inverted
            keyExtractor={(r) => String(r.key)}
            extraData={picked}
            getItemLayout={(_, i) => ({ length: side + GAP, offset: (side + GAP) * i, index: i })}
            onEndReached={() => void load(false)}
            onEndReachedThreshold={2}
            initialNumToRender={12}
            windowSize={9}
            renderItem={({ item }) => <Row row={item} side={side} picked={picked} onOpen={open} onFlip={flip} />}
          />
        )}
        {status === 'authorized' || status === 'limited' ? bar(false) : null}
      </View>
      <Viewer items={view?.only ?? items} newestFirst={!view?.only} at={view ? view.at : null} picked={picked} onFlip={flip} onClose={() => setView(null)} onMore={() => void load(false)} bar={bar(true)} />
    </Modal>
  );
}

/** One row: earlier on the left, left to right; an incomplete row (the newest) aligns left */
function Row({ row, side, picked, onOpen, onFlip }: { row: GridRow<PhotoItem>; side: number; picked: string[]; onOpen: (id: string) => void; onFlip: (id: string) => void }) {
  return (
    <View style={{ flexDirection: 'row', justifyContent: 'flex-start', gap: GAP, height: side, marginBottom: GAP }}>
      {row.cells.map((item) => (
        <Tile key={item.id} item={item} side={side} order={pickOrder(picked, item.id)} onOpen={onOpen} onFlip={onFlip} />
      ))}
    </View>
  );
}

/** One cell: tap the thumbnail to see the full image, tap the circle at the top right to select */
const Tile = React.memo(
  function Tile({ item, side, order, onOpen, onFlip }: { item: PhotoItem; side: number; order: number; onOpen: (id: string) => void; onFlip: (id: string) => void }) {
    return (
      <Pressable accessibilityRole="imagebutton" onPress={() => onOpen(item.id)} style={{ width: side, height: side }}>
        <Image source={{ uri: item.uri }} style={{ width: side, height: side }} accessibilityIgnoresInvertColors />
        {order > 0 ? <View pointerEvents="none" style={[StyleSheet.absoluteFill, styles.dim]} /> : null}
        {item.video ? <Text style={styles.dur}>{clock(item.duration)}</Text> : null}
        <Circle order={order} onPress={() => onFlip(item.id)} style={styles.tileCircle} />
      </Pressable>
    );
  },
  // Taps use the latest version (given fresh every time); here we only check whether what is drawn changed
  (a, b) => a.item === b.item && a.side === b.side && a.order === b.order,
);

/** Top right circle: white ring when unselected, orange fill with the ordinal when selected */
function Circle({ order, onPress, style, big }: { order: number; onPress: () => void; style?: object; big?: boolean }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const d = big ? 30 : 24;
  return (
    <Pressable accessibilityRole="checkbox" accessibilityState={{ checked: order > 0 }} accessibilityLabel={tr('photos.pick')} onPress={onPress} hitSlop={10} style={style}>
      <View style={[{ width: d, height: d, borderRadius: d / 2 }, order > 0 ? { backgroundColor: t.primary } : styles.ring]}>
        {order > 0 ? <Text style={[styles.num, { lineHeight: d, fontSize: big ? 16 : 14 }]}>{order}</Text> : null}
      </View>
    </Pressable>
  );
}

/** Text button on the left of the bottom bar ("Preview"): fades when disabled but still absorbs the tap (same as BigButton in buttons.tsx) */
function TextButton({ label, color, disabled, onPress }: { label: string; color: string; disabled: boolean; onPress: () => void }) {
  return (
    <Pressable accessibilityRole="button" accessibilityState={{ disabled }} onPress={disabled ? undefined : () => onPress()} hitSlop={12} style={({ pressed }) => [styles.textBtn, { opacity: disabled ? 0.35 : pressed ? 0.6 : 1 }]}>
      <Text numberOfLines={1} style={{ color, fontSize: 17 }}>
        {label}
      </Text>
    </Pressable>
  );
}

/**
 * Fullscreen full-image view: scaled to fit the screen without cropping, black background; swipe left/right for neighbours, pinch to zoom.
 * Back at top left, selection circle at top right and the bottom bar float over the image, with a darkening gradient underneath so text is legible; one tap hides everything leaving only the image, another tap brings it back.
 * newestFirst: items is the newest-first list (entered from a cell). Horizontally it is also laid out back to front: the left one is earlier and the right one newer, matching the cell order,
 * and reading earlier ones just appends after, so the one being viewed does not move. Items entered via "Preview" go left to right in selection order.
 */
function Viewer({ items, newestFirst, at, picked, onFlip, onClose, onMore, bar }: { items: PhotoItem[]; newestFirst: boolean; at: number | null; picked: string[]; onFlip: (id: string) => void; onClose: () => void; onMore: () => void; bar: React.ReactNode }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const insets = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();
  const [page, setPage] = useState(at ?? 0);
  const [big, setBig] = useState<Record<string, string>>({});
  /** Whether back, circle and bottom bar are shown */
  const [shown, setShown] = useState(true);
  const fade = useRef(new Animated.Value(1)).current;
  const previewSide = Math.min(PREVIEW_SIDE_MAX, Math.round(Math.max(width, height)));
  // On every open (or switching from the grid to "Preview"): start from the given one with buttons shown. Fixed before this draw so the list's first layout is already on that one
  const opened = at === null ? null : `${newestFirst ? 'all' : 'picked'}-${at}`;
  const [was, setWas] = useState(opened);
  if (opened !== was) {
    setWas(opened);
    if (at !== null) {
      setPage(at);
      setShown(true);
    }
  }
  useEffect(() => {
    Animated.timing(fade, { toValue: shown ? 1 : 0, duration: 160, useNativeDriver: true }).start();
  }, [shown, fade]);
  // The current one and its neighbours are swapped to crisp full images (thumbnails fill in meanwhile). Video covers too: thumbnails are cropped square, so stretched over the screen they are blurry and lose the edges
  useEffect(() => {
    if (at === null) return;
    for (const i of [page - 1, page, page + 1]) {
      const it = items[i];
      if (!it || big[it.id]) continue;
      photos
        .preview(it.id, previewSide)
        .then((uri) => setBig((b) => ({ ...b, [it.id]: uri })))
        .catch(() => undefined);
    }
    if (newestFirst && page > items.length - 6) onMore();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page, at, items.length, previewSide]);
  const last = Math.max(0, items.length - 1);
  const cur = items[Math.min(page, last)];
  return (
    <Modal visible={at !== null} transparent animationType="fade" onRequestClose={onClose} supportedOrientations={['portrait', 'landscape']}>
      <View style={styles.full}>
        <FlatList
          // Rotated or a new batch of images: re-lay out from the one being viewed using the new width
          key={`${width}x${height}-${newestFirst ? 'all' : 'picked'}`}
          data={items}
          keyExtractor={(x) => x.id}
          horizontal
          inverted={newestFirst}
          pagingEnabled
          initialScrollIndex={Math.min(page, last)}
          getItemLayout={(_, i) => ({ length: width, offset: width * i, index: i })}
          showsHorizontalScrollIndicator={false}
          onMomentumScrollEnd={(e) => setPage(Math.max(0, Math.min(last, Math.round(e.nativeEvent.contentOffset.x / width))))}
          windowSize={3}
          renderItem={({ item }) => (
            <ScrollView style={{ width, height }} maximumZoomScale={item.video ? 1 : 4} centerContent showsVerticalScrollIndicator={false} showsHorizontalScrollIndicator={false} contentContainerStyle={{ width, height }}>
              {/* The whole screen takes this tap: tapping the image or the black margins beside it both hide / show the buttons */}
              <Pressable accessible={false} accessibilityRole="button" onPress={() => setShown((s) => !s)} style={{ width, height, alignItems: 'center', justifyContent: 'center' }}>
                <Image source={{ uri: big[item.id] ?? item.uri }} style={{ width, height }} resizeMode="contain" accessibilityIgnoresInvertColors />
                {item.video ? (
                  <View pointerEvents="none" style={styles.play}>
                    <Sym name="play.circle.fill" else="arrowRight" size={56} color="#FFFFFF" />
                    <Text style={{ color: '#FFFFFF', fontSize: 15, fontWeight: '600' }}>{clock(item.duration)}</Text>
                  </View>
                ) : null}
              </Pressable>
            </ScrollView>
          )}
        />
        {/* Layer floating over the image: when hidden it does not take taps, the whole screen is the image */}
        <Animated.View pointerEvents={shown ? 'box-none' : 'none'} style={[StyleSheet.absoluteFill, { opacity: fade }]}>
          <View pointerEvents="none" style={[styles.shadeTop, { height: insets.top + 84 }]} />
          <Drop height={44} say={tr('detail.pictureClose')} onPress={onClose} style={{ position: 'absolute', top: insets.top + 5, left: 16, width: 44 }} icon={<Sym name="chevron.left" else="back" size={16} color={t.text} />} />
          {cur ? <Circle big order={pickOrder(picked, cur.id)} onPress={() => onFlip(cur.id)} style={{ position: 'absolute', top: insets.top + 12, right: 22 }} /> : null}
          <View pointerEvents="box-none" style={styles.viewerBar}>
            <View pointerEvents="none" style={[StyleSheet.absoluteFill, styles.shadeBottom]} />
            {bar}
          </View>
        </Animated.View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  head: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 16, paddingBottom: 10 },
  headSide: { minWidth: 64 },
  title: { fontSize: 17, fontWeight: '600', textAlign: 'center' },
  limited: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 16, paddingVertical: 10, marginHorizontal: 12, marginBottom: 8, borderRadius: 12, borderCurve: 'continuous' },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 12, paddingHorizontal: 32 },
  empty: { textAlign: 'center', fontSize: 15 },
  bar: { paddingHorizontal: 16, paddingTop: 10, gap: 6 },
  barRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 16 },
  textBtn: { minHeight: 40, minWidth: 44, justifyContent: 'center' },
  add: { minHeight: 40, borderRadius: 20, minWidth: 92, paddingHorizontal: 18, paddingVertical: 6 },
  note: { fontSize: 14, textAlign: 'center' },
  dim: { backgroundColor: 'rgba(255,255,255,0.25)' },
  dur: { position: 'absolute', left: 6, bottom: 4, color: '#FFFFFF', fontSize: 13, fontWeight: '600', textShadowColor: 'rgba(0,0,0,0.6)', textShadowRadius: 2 },
  tileCircle: { position: 'absolute', top: 5, right: 5 },
  ring: { borderWidth: 1.5, borderColor: '#FFFFFF', backgroundColor: 'rgba(0,0,0,0.18)' },
  num: { color: '#1C1C1E', fontWeight: '700', textAlign: 'center' },
  full: { flex: 1, backgroundColor: '#000000' },
  play: { position: 'absolute', alignItems: 'center', gap: 8 },
  viewerBar: { position: 'absolute', left: 0, right: 0, bottom: 0, paddingTop: 36 },
  shadeTop: { position: 'absolute', left: 0, right: 0, top: 0, experimental_backgroundImage: 'linear-gradient(180deg, rgba(0,0,0,0.55) 0%, rgba(0,0,0,0) 100%)' },
  shadeBottom: { experimental_backgroundImage: 'linear-gradient(180deg, rgba(0,0,0,0) 0%, rgba(0,0,0,0.6) 100%)' },
});
