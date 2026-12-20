// Search chat history (from the chat info page):
// a search box on top (ready to type on arrival), below it the messages in this conversation containing the words, newest first; each shows who said it, when, and the message (the words in orange).
// Tapping one goes back to the chat and stops at that message. Only what is stored on this phone.
import React, { useEffect, useMemo, useState } from 'react';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { useTheme } from '../../theme/ThemeProvider';
import { Page } from '../../ui/page';
import { Sym } from '../../ui/native';
import { listTime, nameOf } from '../../people/model.ts';
import { people, usePeople } from '../../people/store.ts';
import type { ChatMsg } from '../../people/repo.ts';

export function ChatSearchScreen({ navigation, route }: { navigation: any; route: any }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const id: string = route.params?.id;
  const c = usePeople((s) => s.data.contacts.find((x) => x.account_id === id));
  const [q, setQ] = useState('');
  const [found, setFound] = useState<ChatMsg[] | null>(null);
  const now = useMemo(() => Date.now(), []);

  // search once typing pauses (searching on every letter is too often)
  useEffect(() => {
    const w = q.trim();
    if (!w) return setFound(null);
    let live = true;
    const timer = setTimeout(() => void people.searchTalk(id, w).then((x) => live && setFound(x)), 200);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [q, id]);

  const name = c ? nameOf(c) : '';
  const who = (m: ChatMsg) => (m.dir === 'out' ? tr(m.by === 'clone' ? 'contactChat.yourClone' : 'chatInfo.me') : m.by === 'clone' ? tr('contactChat.theirClone', { name }) : name);
  const open = (m: ChatMsg) => navigation.navigate('ContactChat', { id, focus: m.msg_id }, { pop: true });

  return (
    <Page title={tr('chatInfo.search')} scroll={{ keyboardShouldPersistTaps: 'handled', keyboardDismissMode: 'on-drag' }}>
      <View style={[styles.search, { backgroundColor: t.card }]}>
        <Sym name="magnifyingglass" else="search" size={16} color={t.textSub} />
        <TextInput value={q} onChangeText={setQ} autoFocus placeholder={tr('chatInfo.searchHint')} placeholderTextColor={t.textSub} accessibilityLabel={tr('chatInfo.search')} returnKeyType="search" autoCorrect={false} autoCapitalize="none" style={{ flex: 1, color: t.text, fontSize: 17, paddingVertical: 0 }} />
        {q ? (
          <Pressable accessibilityRole="button" accessibilityLabel={tr('common.close')} onPress={() => setQ('')} hitSlop={14}>
            <Sym name="xmark.circle.fill" else="closeSmall" size={17} color={t.textFaint} />
          </Pressable>
        ) : null}
      </View>
      {found && !found.length ? <Text style={[styles.none, { color: t.textSub }]}>{tr('chatInfo.searchNone', { q: q.trim() })}</Text> : null}
      {found?.length ? (
        <View style={[styles.list, { backgroundColor: t.card }]}>
          {found.map((m, i) => (
            <View key={m.msg_id}>
              {i ? <View style={[styles.sep, { backgroundColor: t.separator }]} /> : null}
              <Pressable accessibilityRole="button" onPress={() => open(m)} style={({ pressed }) => [styles.row, pressed ? { backgroundColor: t.secondary } : null]}>
                <View style={{ flexDirection: 'row', alignItems: 'baseline', gap: 8 }}>
                  <Text numberOfLines={1} style={{ flex: 1, color: t.textSub, fontSize: 14, lineHeight: 19 }}>{who(m)}</Text>
                  <Text style={{ color: t.textSub, fontSize: 14, fontVariant: ['tabular-nums'] }}>{listTime(m.server_ms ?? m.created_ms, now, tr)}</Text>
                </View>
                <Text numberOfLines={3} style={{ color: t.text, fontSize: 17, lineHeight: 23 }}>
                  {marked(m.text ?? '', q.trim()).map((p, k) => (p.hit ? <Text key={k} style={{ color: t.accentText, fontWeight: '600' }}>{p.s}</Text> : p.s))}
                </Text>
              </Pressable>
            </View>
          ))}
        </View>
      ) : null}
    </Page>
  );
}

/** Split a message around the searched words and mark the hits (ignoring case); a long one starts a little before the first hit */
export function marked(text: string, q: string): { s: string; hit: boolean }[] {
  const flat = text.replace(/\s+/g, ' ');
  const w = q.toLowerCase();
  if (!w) return [{ s: flat, hit: false }];
  const low = flat.toLowerCase();
  const first = low.indexOf(w);
  const from = first > 40 ? first - 20 : 0;
  const s = (from ? '…' : '') + flat.slice(from);
  const l = (from ? '…' : '') + low.slice(from);
  const out: { s: string; hit: boolean }[] = [];
  let at = 0;
  for (let i = l.indexOf(w); i >= 0; i = l.indexOf(w, at)) {
    if (i > at) out.push({ s: s.slice(at, i), hit: false });
    out.push({ s: s.slice(i, i + w.length), hit: true });
    at = i + w.length;
  }
  if (at < s.length) out.push({ s: s.slice(at), hit: false });
  return out;
}

const styles = StyleSheet.create({
  search: { height: 44, borderRadius: 22, paddingLeft: 12, paddingRight: 10, flexDirection: 'row', alignItems: 'center', gap: 6 },
  none: { fontSize: 15, lineHeight: 20, textAlign: 'center', paddingTop: 24 },
  list: { borderRadius: 16, borderCurve: 'continuous', overflow: 'hidden' },
  row: { paddingHorizontal: 16, paddingVertical: 12, gap: 4 },
  sep: { height: StyleSheet.hairlineWidth, marginLeft: 16 },
});
