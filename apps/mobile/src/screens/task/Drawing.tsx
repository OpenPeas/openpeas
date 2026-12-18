// Drawings by Claude: diagrams and charts Claude draws on the PC for people are drawn in place in the conversation where they appeared, with the question card that follows right beneath.
// - Same width as the conversation; once the height is measured the whole thing is laid out and scrolls with the conversation, with no scrollbar inside. Before measuring, a height is estimated from the content and reserved (a whole SVG estimates well);
//   measured heights are remembered, so scrolling back or reopening doesn't jump.
// - The content is written by Claude: it is enclosed in a web view, with no file access, no login state, nothing stored, loading only from a few public sources (the content security policy in the shell),
//   and no navigating away; tapping a link asks first, then opens in the phone's browser. Scripts in the drawing run as usual (charts rely on them).
// - The first version is view-only: buttons in the drawing that would "send a message for you" don't send when tapped; recognized ones are noted below the drawing.
// - Not drawn yet, too large, failed to draw, or an older PC client that sent no content: each gets one plain sentence, no blank block.
// How the page is assembled and how messages the page sends back are recognized are all in drawing/page.ts (pure functions, tested in Node).

import React, { memo, useCallback, useMemo, useRef, useState } from 'react';
import { Linking, Modal, Pressable, StyleSheet, Text, View, type LayoutChangeEvent } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTranslation } from 'react-i18next';
import { WebView, type WebViewMessageEvent } from 'react-native-webview';
import { Drop } from '../../ui/gel';
import { Sym } from '../../ui/native';
import { useConfirm } from '../../ui/kit';
import { useScheme, useTheme } from '../../theme/ThemeProvider';
import type { DetailMessage } from '../../sync/ledger.ts';
import { clampHeight, drawingPage, drawingState, estimateHeight, hasDeadButtons, heightKey, knownHeight, linkForAsk, mayLoad, readMessage, rememberHeight, webLink } from './drawing/page.ts';

/** The most drawings actually rendered at once on a conversation page (each is a web view, too many is too much for the phone): the newest few are drawn directly, earlier ones only when tapped. */
export const LIVE_DRAWINGS = 3;

/** When a drawing last measured a new height: the conversation page uses it to tell "drawing measured its height" from "new activity arrived", and the former doesn't show "new activity". */
let resizedAt = 0;
export const drawingResizedLately = (within = 600) => Date.now() - resizedAt < within;

type Props = { m: DetailMessage; /** Not one of the newest few: first takes up just one row, drawn only when tapped */ live: boolean };

export const Drawing = memo(function Drawing({ m, live }: Props) {
  const { t: tr } = useTranslation();
  const [woken, setWoken] = useState(false);
  const st = drawingState(m);
  if (st.kind === 'too_big') return <Sentence text={tr('detail.drawingTooBig')} />;
  if (st.kind === 'missing') return <Sentence text={tr('detail.drawingOnPc')} />;
  if (!live && !woken) return <Sentence text={tr('detail.drawingOlder')} onPress={() => setWoken(true)} />;
  return <Drawn code={st.code} />;
});

/** Drawings that can't be drawn, weren't delivered, or haven't been opened: one light-background line, no blank block. */
function Sentence({ text, onPress }: { text: string; onPress?: () => void }) {
  const t = useTheme();
  const body = (
    <View accessible={!onPress} accessibilityRole="text" accessibilityLabel={text} style={[styles.sentence, { backgroundColor: t.secondary }]}>
      <Sym name="photo" else="photo" size={16} weight="regular" color={t.textSub} />
      <Text style={[styles.sentenceText, { color: t.textSub }]}>{text}</Text>
    </View>
  );
  if (!onPress) return body;
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={text} onPress={onPress}>
      {body}
    </Pressable>
  );
}

function Drawn({ code }: { code: string }) {
  const t = useTheme();
  const { t: tr, i18n } = useTranslation();
  const dark = useScheme() === 'dark';
  const confirm = useConfirm();
  const [width, setWidth] = useState(0);
  const [height, setHeight] = useState<number | null>(null);
  const [failed, setFailed] = useState(false);
  const [zoom, setZoom] = useState(false);
  const got = useRef(false);

  const key = heightKey(code, width, dark);
  const shown = height ?? knownHeight(key) ?? estimateHeight(code, width);
  const html = useMemo(() => drawingPage({ code, dark, pageBg: t.grouped, lang: i18n.language }), [code, dark, t.grouped, i18n.language]);
  const dead = useMemo(() => hasDeadButtons(code), [code]);

  const onLayout = useCallback((e: LayoutChangeEvent) => {
    const w = Math.round(e.nativeEvent.layout.width);
    setWidth((old) => {
      if (old !== w) setHeight(null); // Width changed (rotation, iPad split view): measure again
      return w;
    });
  }, []);

  const openLink = useCallback(
    async (url: string) => {
      // Ask first, then open in the phone's browser, not inside the view
      if (await confirm({ title: tr('detail.drawingLinkTitle'), body: tr('detail.drawingLinkBody', { url: linkForAsk(url) }), confirm: tr('detail.drawingLinkOpen'), danger: false })) void Linking.openURL(url).catch(() => {});
    },
    [confirm, tr],
  );

  const onMessage = useCallback(
    (e: WebViewMessageEvent) => {
      const msg = readMessage(e.nativeEvent.data);
      if (!msg) return;
      if (msg.type === 'height') {
        // An empty drawing doesn't count as measured: wait for its own script to finish drawing (charts); one that stays empty is judged "failed to draw" at the ready step
        if (msg.height < 4) return;
        const h = clampHeight(msg.height);
        got.current = true;
        rememberHeight(key, h);
        setHeight((old) => {
          if (old !== h) resizedAt = Date.now();
          return h;
        });
      } else if (msg.type === 'link') void openLink(msg.url);
      else if (msg.type === 'failed') setFailed(true);
      else if (msg.type === 'ready') {
        // Whole page loaded but still empty: wait a bit more (the script may still be drawing); if still empty it failed to draw
        setTimeout(() => !got.current && setFailed(true), 2500);
      }
    },
    [key, openLink],
  );

  if (failed) return <Sentence text={tr('detail.drawingFailed')} />;
  return (
    <View onLayout={onLayout} style={styles.wrap}>
      {width > 0 ? (
        <View style={{ height: shown }}>
          <Page html={html} onMessage={onMessage} onFailed={() => setFailed(true)} onLink={openLink} label={tr('detail.drawing')} />
          {/* Not drawn yet: takes the estimated height with one sentence in the middle, not a white block */}
          {height === null && knownHeight(key) === undefined ? (
            <View pointerEvents="none" style={[StyleSheet.absoluteFill, styles.loading, { backgroundColor: t.grouped }]}>
              <Text style={[styles.sentenceText, { color: t.textSub }]}>{tr('detail.drawingLoading')}</Text>
            </View>
          ) : null}
        </View>
      ) : null}
      <View style={styles.under}>
        {/* View-only: buttons that won't send a message when tapped are noted, so nobody thinks tapping works */}
        {dead ? <Text style={[styles.note, { color: t.textSub }]}>{tr('detail.drawingDeadButtons')}</Text> : <View style={{ flex: 1 }} />}
        <Pressable accessibilityRole="button" accessibilityLabel={tr('detail.drawingZoom')} hitSlop={14} onPress={() => setZoom(true)}>
          <Text style={[styles.zoom, { color: t.accentText }]}>{tr('detail.drawingZoom')}</Text>
        </Pressable>
      </View>
      {zoom ? <Zoomed code={code} dark={dark} lang={i18n.language} onClose={() => setZoom(false)} onLink={openLink} /> : null}
    </View>
  );
}

/**
 * The enclosed web view. Content comes only from the page we give it (blank address), and any other address is never allowed to load on its own;
 * no login state, nothing stored (incognito, no shared cookies, no local storage), no file access, no opening new windows by itself.
 */
function Page({ html, onMessage, onFailed, onLink, label, zoom = false }: { html: string; onMessage?: (e: WebViewMessageEvent) => void; onFailed: () => void; onLink: (url: string) => void; label: string; zoom?: boolean }) {
  return (
    <WebView
      accessibilityLabel={label}
      source={{ html, baseUrl: 'about:blank' }}
      originWhitelist={['*']}
      onShouldStartLoadWithRequest={(req) => {
        if (mayLoad(req.url)) return true;
        // The page wants to navigate away (script changes the address, a form, a link that wasn't blocked): not allowed; for a web page's link, follow the link, asking first
        const url = webLink(req.url);
        if (url && req.isTopFrame !== false) onLink(url);
        return false;
      }}
      onMessage={onMessage}
      onError={onFailed}
      onHttpError={onFailed}
      onContentProcessDidTerminate={onFailed}
      onRenderProcessGone={onFailed}
      javaScriptEnabled
      javaScriptCanOpenWindowsAutomatically={false}
      setSupportMultipleWindows={false}
      incognito
      sharedCookiesEnabled={false}
      thirdPartyCookiesEnabled={false}
      domStorageEnabled={false}
      allowFileAccess={false}
      allowFileAccessFromFileURLs={false}
      allowUniversalAccessFromFileURLs={false}
      geolocationEnabled={false}
      allowsLinkPreview={false}
      allowsBackForwardNavigationGestures={false}
      dataDetectorTypes="none"
      mediaPlaybackRequiresUserAction
      allowsInlineMediaPlayback
      textZoom={100}
      scrollEnabled={zoom}
      bounces={false}
      overScrollMode="never"
      nestedScrollEnabled={false}
      showsVerticalScrollIndicator={zoom}
      showsHorizontalScrollIndicator={zoom}
      setBuiltInZoomControls={zoom}
      setDisplayZoomControls={false}
      automaticallyAdjustContentInsets={false}
      contentInsetAdjustmentBehavior="never"
      style={styles.page}
      containerStyle={styles.page}
    />
  );
}

/** Full-screen zoom: on a phone the text in a whole SVG shrinks very small, so here two fingers can zoom and drag to look, and landscape is wider. Close at top right. */
function Zoomed({ code, dark, lang, onClose, onLink }: { code: string; dark: boolean; lang: string; onClose: () => void; onLink: (url: string) => void }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const insets = useSafeAreaInsets();
  const html = useMemo(() => drawingPage({ code, dark, pageBg: t.grouped, lang, zoom: true }), [code, dark, t.grouped, lang]);
  return (
    <Modal visible animationType="fade" onRequestClose={onClose} supportedOrientations={['portrait', 'landscape']}>
      <View style={{ flex: 1, backgroundColor: t.grouped, paddingTop: insets.top + 54, paddingBottom: insets.bottom }}>
        <Page html={html} onFailed={onClose} onLink={onLink} label={tr('detail.drawing')} zoom />
        <Drop height={44} say={tr('detail.pictureClose')} onPress={onClose} style={{ position: 'absolute', top: insets.top + 5, right: 16, width: 44 }} icon={<Sym name="xmark" else="closeSmall" size={16} color={t.text} />} />
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  wrap: { alignSelf: 'stretch', gap: 4 },
  page: { flex: 1, backgroundColor: 'transparent' },
  loading: { alignItems: 'center', justifyContent: 'center', borderRadius: 18, borderCurve: 'continuous' },
  sentence: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 44, borderRadius: 18, borderCurve: 'continuous', paddingHorizontal: 14, paddingVertical: 12 },
  sentenceText: { flexShrink: 1, fontSize: 14, lineHeight: 19 },
  under: { flexDirection: 'row', alignItems: 'flex-start', gap: 12 },
  note: { flex: 1, fontSize: 13, lineHeight: 18 },
  zoom: { fontSize: 13, lineHeight: 18, fontWeight: '500' },
});
