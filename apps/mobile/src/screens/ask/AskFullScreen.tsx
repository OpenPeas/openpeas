// Full brief: at the top page through versions and see what this version changed, below read field by field, and at the very bottom "Copy full text". Unsent drafts are viewed on this page too.
import React, { useEffect, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { useTheme } from '../../theme/ThemeProvider';
import { PillButton } from '../../ui/kit';
import { MenuButton } from '../../ui/menu';
import { copyText, Sym } from '../../ui/native';
import { Page } from '../../ui/page';
import { shortProject } from '../../ui/fmt.ts';
import { fileOf } from '../../people/chat.ts';
import { fileSize } from '../../people/chatView.ts';
import { previewFile } from '../../people/native.ts';
import type { ChatMsg, FileRef } from '../../people/repo.ts';
import { askBook, peerName, useAsk, useAskDraft, useAsks, useCovered, useViewOpts } from '../../people/ask/app.ts';
import { speakerOf } from '../../people/ask/fold.ts';
import { fullText, fullView } from '../../people/ask/view.ts';
import { Chip } from './Chip';
import { Covered, styles as s, useAskToast, warmBg, Words } from './parts';
import { useReport } from './report';

/** One field: the title and the lines below it */
const SEC = { gap: 4, paddingHorizontal: 18, paddingVertical: 14 } as const;

export function AskFullScreen({ navigation, route }: { navigation: any; route: any }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const o = useViewOpts();
  const n = useAsks();
  const d = useAskDraft(route.params?.draft);
  const r = useAsk(route.params?.id);
  const last = r?.f.version ?? 1;
  const [v, setV] = useState<number>(Math.min(route.params?.v ?? last, last));
  const [said, setSaid] = useState<ChatMsg[]>([]);
  const id = r?.ask_id ?? '';
  const peer = r?.peer ?? d?.to ?? '';
  const name = peerName(peer);
  const [toast, say] = useAskToast(`full:${id || d?.draft_id}`);
  const [report, onTheirs] = useReport(peer, name, id, say);
  // Drafts for revising requirements or switching to another person: the checklist may contain items he wrote in the original task
  const old = useAsk(d?.revise_of?.ask_id ?? d?.swap?.ask_id);
  const covered = useCovered(r ?? old, said);
  const here = !!r || !!d?.brief;
  useEffect(() => {
    if (!here) return navigation.goBack();
    if (id) void askBook()?.sawVersion(id), void askBook()?.said(id).then(setSaid);
  }, [id, here, n, navigation]);
  if (!here) return null;

  const ver = r?.f.versions[v - 1];
  const prev = r?.f.versions[v - 2];
  const src = ver?.source_msg_id ? said.find((m) => m.msg_id === ver.source_msg_id) : undefined;
  const byMe = ver ? speakerOf(ver) !== peer : true;
  // The fields as of this version: ones not changed are the current ones
  const b = r ? { ...r.f.fields, ...(ver?.fields ?? {}), items: ver?.items ?? r.f.items } : d!.brief!;
  const f = fullView({ b, name, how: r ? (r.mine ? 'sent' : 'taken') : d?.revise_of ? 'sent' : 'draft', v: ver, prev, said: src?.text, byMe }, o);
  const title = String((b as { title?: unknown }).title ?? '');
  const files = (Array.isArray((b as { attachments?: unknown }).attachments) ? (b as { attachments: FileRef[] }).attachments : []).filter((x) => x && typeof x.blob_id === 'string' && typeof x.name === 'string');
  const project = shortProject(r ? askBook()?.project(r) : d?.project_name) || undefined;
  const open = async (x: FileRef) => {
    const p = await fileOf(x);
    if (!p || !(await previewFile(p, x.mime, x.name))) say(tr('contactChat.openFailed'));
  };
  const theirs = !!src && !byMe;
  return (
    <Covered.Provider value={covered}>
    <View style={{ flex: 1 }}>
      <Page title={tr('ask.full')} sub={covered.some((x) => title.includes(x)) ? tr('contactChat.masked') : title} toast={toast}>
        {last > 1 ? (
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
            <Chip on={v === last} label={tr('ask.ver', { n: last })} onPress={() => setV(last)} />
            <Chip on={v === last - 1} label={tr('ask.ver', { n: last - 1 })} onPress={() => setV(last - 1)} />
            {last === 3 ? <Chip on={v === 1} label={tr('ask.ver', { n: 1 })} onPress={() => setV(1)} /> : null}
            {last > 3 ? (
              <MenuButton say={tr('ask.older')} feel="pick" items={Array.from({ length: last }, (_, i) => last - i).map((x) => ({ id: String(x), title: tr('ask.ver', { n: x }), on: x === v }))} onPick={(x) => setV(Number(x))}>
                <View style={{ minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 16, borderRadius: 22, borderWidth: 1.5, borderColor: v < last - 1 ? t.primary : 'transparent', backgroundColor: t.card }}>
                  <Text style={{ fontSize: 16, lineHeight: 21, color: v < last - 1 ? t.accentText : t.text }}>{v < last - 1 ? tr('ask.ver', { n: v }) : tr('ask.older')}</Text>
                  <Sym name="chevron.down" else="chevronDown" size={12} color={t.chevron} />
                </View>
              </MenuButton>
            ) : null}
          </View>
        ) : null}
        {f.banner ? (
          <View style={[s.block, { backgroundColor: warmBg(t), gap: 6 }]}>
            <Text style={[s.sub, { color: t.accentText, fontWeight: '600' }]}>{f.banner.title}</Text>
            {f.banner.by ? <Text style={[s.sub, { color: t.textBody }]}>{f.banner.by}</Text> : null}
            {f.banner.said ? (
              <Pressable accessibilityRole="text" disabled={!theirs} onLongPress={() => src?.text && onTheirs({ msg_id: src.msg_id, text: src.text, at: src.server_ms ?? src.created_ms })}>
                <Words x={f.banner.said} style={[s.body, { color: t.text }]} />
              </Pressable>
            ) : null}
          </View>
        ) : null}
        {/* A thin line between fields, running to the edge */}
        <View style={{ borderRadius: 24, borderCurve: 'continuous', overflow: 'hidden', backgroundColor: t.card }}>
          {f.sections.map((x, k) => (
            <View key={x.key} style={[SEC, k ? { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: t.separator } : null]}>
              <Text accessibilityRole="header" style={[s.small, { color: t.textSub }]}>{x.title}</Text>
              {x.lines.map((l, i) => (
                <View key={i} style={{ flexDirection: 'row', gap: 8 }}>
                  {l.text && x.list !== 'plain' ? <Text style={[s.body, { minWidth: 12, color: t.textSub, fontVariant: ['tabular-nums'] }]}>{x.list === 'num' ? l.n : '•'}</Text> : null}
                  <View style={{ flex: 1 }}>
                    {l.text ? <Words x={l.text} sel tail={l.nice ? <Text style={{ color: t.textSub, fontSize: 15 }}>{`  ${tr('ask.nice')}`}</Text> : null} style={[s.body, { color: t.text }]} /> : null}
                    {l.note ? <Words x={l.note} style={[s.note, { color: t.accentText, fontWeight: '600' }]} /> : null}
                  </View>
                </View>
              ))}
            </View>
          ))}
          {files.length ? (
            <View style={[SEC, { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: t.separator }]}>
              <Text accessibilityRole="header" style={[s.small, { color: t.textSub }]}>{tr('ask.secFiles')}</Text>
              {files.map((x) => (
                <Pressable key={x.blob_id} accessibilityRole="button" onPress={() => void open(x)} style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 44, opacity: pressed ? 0.5 : 1 })}>
                  <Sym name="doc" else="file" size={20} weight="regular" color={t.textBody} />
                  <Text numberOfLines={2} style={[s.body, { flex: 1, color: t.text }]}>{x.name}</Text>
                  <Text style={[s.small, { color: t.textSub }]}>{fileSize(x.size)}</Text>
                </Pressable>
              ))}
            </View>
          ) : null}
        </View>
        <PillButton label={tr('ask.copyAll')} onPress={() => (copyText(fullText(title, project, f, o)), say(tr('ask.copied')))} />
      </Page>
      {report}
    </View>
    </Covered.Provider>
  );
}
