// The page reached from the profile page's "Ignored" and "Done" rows (contact-profile spec sections 4 and 5). Route askIgnored: { peer, kind: 'ignored' | 'done' }.
// One card per item with space between; tapping an item opens it (one they entrusted to me goes to the taking page, one I entrusted to them goes to the item page). What to show is decided by ignoredView.ts.
import React, { useMemo } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { useTheme } from '../../theme/ThemeProvider';
import { Page } from '../../ui/page';
import { Chevron } from '../../ui/kit';
import { Row } from '../../ui/primitives';
import { Avatar } from '../../ui/Avatar';
import { askBook, useAsks } from '../../people/ask/app.ts';
import { openAsk } from '../../people/askBox.ts';
import { nameOf } from '../../people/model.ts';
import { peopleSnapshot, usePeople } from '../../people/store.ts';
import { finishedOf, ignoredOf, listRow, type ListRow } from './ignoredView.ts';
import { heardAt } from './incomingPc.ts';

const K = (k: string) => `ask.in.${k}`;
type Nav = { navigate: (name: string, params?: object) => void };

/** The count on the right of those two profile rows (0 if none): used by ContactProfileScreen */
export function useAskCounts(peer: string): { ignored: number; done: number } {
  const n = useAsks();
  return useMemo(() => {
    const asks = askBook()?.asks.values() ?? [];
    const all = [...asks];
    return { ignored: ignoredOf(all, peer, heardAt(peer)).length, done: finishedOf(all, peer).length };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [n, peer]);
}

/** The two rows on the profile page (contact-profile spec sections 4 and 5): "Done | N ›" shows "None" on the right and cannot be tapped when empty; "Ignored | N ›" is not shown when empty */
export function ProfileAskRows({ peer, navigation }: { peer: string; navigation: Nav }) {
  const { t: tr } = useTranslation();
  const n = useAskCounts(peer);
  return (
    <>
      {n.done ? <Row title={tr('contactProfile.done')} value={tr(K('jian'), { n: n.done })} onPress={() => navigation.navigate('askIgnored', { peer, kind: 'done' })} last={!n.ignored} /> : null}
      {n.ignored ? <Row title={tr('contactProfile.ignored')} value={tr(K('jian'), { n: n.ignored })} onPress={() => navigation.navigate('askIgnored', { peer, kind: 'ignored' })} last /> : null}
    </>
  );
}

export function IgnoredScreen({ route, navigation }: { route: { params?: { peer?: string; kind?: 'ignored' | 'done' } }; navigation: Nav }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const n = useAsks();
  const peer = route.params?.peer ?? '';
  const kind = route.params?.kind === 'done' ? 'done' : 'ignored';
  const contact = usePeople((s) => s.data.contacts.find((c) => c.account_id === peer));
  const name = contact ? nameOf(contact) : tr(K('someone'));
  const now = Math.floor(Date.now() / 60_000) * 60_000;
  const rows: ListRow[] = useMemo(() => {
    const all = [...(askBook()?.asks.values() ?? [])];
    const o = { tr, now, name, nameOf: (a: string) => nameOfAccount(a) ?? tr(K('someone')) };
    const list = kind === 'done' ? finishedOf(all, peer) : ignoredOf(all, peer, heardAt(peer)).sort((a, b) => (b.self.ignored_at ?? 0) - (a.self.ignored_at ?? 0));
    return list.map((r) => listRow(r, kind, o));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [n, peer, kind, name, now, tr]);

  return (
    <Page title={tr(K(kind === 'done' ? 'doneHead' : 'ignoredHead'))} sub={name} gap={10}>
      {rows.length ? (
        rows.map((x) => (
          <Pressable
            key={x.ask_id}
            accessibilityRole="button"
            accessibilityLabel={[x.line1, x.title, x.line3].filter(Boolean).join('，')}
            onPress={() => openAsk(navigation, x.ask_id)}
            style={({ pressed }) => [st.card, { backgroundColor: t.card, opacity: pressed ? 0.6 : 1 }]}
          >
            <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
              {/* One gray line with their small avatar */}
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                {contact ? <Avatar name={contact.name || contact.publicName} email={contact.email} photo={contact.avatar} uri={contact.publicAvatarUrl} size={18} /> : null}
                <Text numberOfLines={1} style={[st.small, { color: t.textSub, flexShrink: 1 }]}>
                  {x.line1}
                </Text>
              </View>
              <Text numberOfLines={2} style={[st.title, { color: t.text }]}>
                {x.title}
              </Text>
              {x.line3 ? (
                <Text numberOfLines={1} style={[st.small, { color: t.textSub }]}>
                  {x.line3}
                </Text>
              ) : null}
            </View>
            <Chevron />
          </Pressable>
        ))
      ) : (
        <Text style={[st.empty, { color: t.textSub }]}>{tr(K(kind === 'done' ? 'emptyDone' : 'emptyIgnored'))}</Text>
      )}
      {kind === 'ignored' && rows.length ? <Text style={[st.small, { color: t.textSub, paddingHorizontal: 4 }]}>{tr(K('ignoredNote'), { name })}</Text> : null}
    </Page>
  );
}

/** For an item entrusted to someone else instead, write "Changed to entrusting {other person}": look the name up in contacts */
function nameOfAccount(account: string): string | null {
  const c = peopleSnapshot().data.contacts.find((x) => x.account_id === account);
  return c ? nameOf(c) : null;
}

const st = StyleSheet.create({
  card: { flexDirection: 'row', alignItems: 'center', gap: 10, borderRadius: 18, borderCurve: 'continuous', paddingHorizontal: 16, paddingVertical: 12, minHeight: 64 },
  small: { fontSize: 14, lineHeight: 19 },
  title: { fontSize: 17, lineHeight: 22, fontWeight: '600' },
  empty: { fontSize: 17, lineHeight: 23, textAlign: 'center', paddingTop: 40 },
});
