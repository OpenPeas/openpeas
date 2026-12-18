// Usage page "Contacts" (mockups): what your clone spent in the background on contacts' tasks.
// A separate block on the usage page, one row "Your clone handling contacts' tasks", not counted in the totals above (stated); tap for a separate "Contacts usage" page by person, tap a person to see by task.
// If there is no data (old computer, never ran), the whole block is hidden.
import React, { useMemo, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { useTheme } from '../../theme/ThemeProvider';
import { Chevron } from '../../ui/kit';
import { Avatar } from '../../ui/Avatar';
import { styles as homeStyles } from '../pane/HomeRows';
import { usePeople } from '../../people/store.ts';
import { nameOf } from '../../people/model.ts';
import { askBook, useAsks } from '../../people/ask/app.ts';
import { canEntrust, openAsk } from '../../people/askBox.ts';
import { sync, useUsage } from '../../sync/store.ts';
import type { Usage } from '../../sync/usage.ts';
import { fmtTok, fmtUsd } from './usageModel.ts';
import { noneKey, Note, RankList, RankRow, s, UCard, UsageNow, UsagePage } from './usageParts';
import type { UsageFace } from './usageFresh.ts';
import { useUsageAsk } from './useUsageAsk.ts';
import { contactsMeta, contactsOf, contactsState, isWakeRow, type ContactsUsage } from './contactsUsage.ts';

const money = (x: { usd: number | null; tokens: number }, tr: (k: string, o?: any) => string) => (x.usd === null ? tr('usage.tokOnly', { tok: fmtTok(x.tokens) }) : fmtUsd(x.usd));

/** The block on the usage page: below "By project", above "By usage" */
export function UsageContacts({ u, title, onOpen }: { u: Usage; title: string; onOpen: () => void }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const c = useMemo(() => contactsOf(u.contacts), [u.contacts]);
  if (!c) return null;
  const m = contactsMeta(c);
  const usd = money(c, tr);
  const meta = tr('usage.contacts.meta', { n: m.asks, m: m.peers });
  return (
    <UCard title={title}>
      <Pressable accessibilityRole="button" accessibilityLabel={`${tr('usage.contacts.row')}，${meta}，${usd}`} onPress={onOpen} style={({ pressed }) => [s.rankTop, { minHeight: 44, opacity: pressed ? 0.5 : 1 }]}>
        <View style={{ flex: 1, gap: 2 }}>
          <Text style={[s.row17, { color: t.text }]}>{tr('usage.contacts.row')}</Text>
          <Text style={{ color: t.textSub, fontSize: 15, lineHeight: 20 }}>{meta}</Text>
        </View>
        <View style={{ alignItems: 'flex-end', gap: 2 }}>
          <Text style={[s.row17, homeStyles.round, { color: t.text, fontWeight: '600' }]}>{usd}</Text>
          <Text style={{ color: t.textSub, fontSize: 15, lineHeight: 20 }}>{tr('usage.tokOnly', { tok: fmtTok(c.tokens) })}</Text>
        </View>
        <View style={{ alignSelf: 'center' }}><Chevron /></View>
      </Pressable>
      <Note text={tr('usage.contacts.note')} />
    </UCard>
  );
}

type Range = 'week' | 'month';
/** Last 7 days | last 30 days (same two ranges as the usage page) */
function Seg({ value, onChange }: { value: Range; onChange: (r: Range) => void }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const opts: [Range, string][] = [['week', tr('usage.lastN', { n: 7 })], ['month', tr('usage.lastN', { n: 30 })]];
  return (
    <View accessibilityRole="tablist" style={{ flexDirection: 'row', backgroundColor: t.secondary, borderRadius: 9, padding: 2, marginHorizontal: 16 }}>
      {opts.map(([k, label]) => {
        const on = value === k;
        return (
          <Pressable key={k} accessibilityRole="tab" accessibilityState={{ selected: on }} accessibilityLabel={label} hitSlop={{ top: 4, bottom: 4 }} onPress={() => onChange(k)} style={{ flex: 1, minHeight: 36, alignItems: 'center', justifyContent: 'center', borderRadius: 7, backgroundColor: on ? t.card : 'transparent' }}>
            <Text style={{ color: t.text, fontSize: 15, fontWeight: on ? '600' : '400' }}>{label}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

function useContactsUsage(pc: string, range: Range): { c: ContactsUsage | null | undefined; face: UsageFace; at: number } {
  const saved = useUsage(pc, range);
  const face = useUsageAsk(pc, pc, saved, () => sync.requestUsage(pc || undefined));
  // Not yet received from the computer (null / undefined): say "Loading"; only when received and this block is absent does it say "None in this period"
  const c = useMemo(() => contactsState(saved), [saved]);
  return { c, face, at: saved?.at ?? 0 };
}
const useWho = () => {
  const { t: tr } = useTranslation();
  const contacts = usePeople((x) => x.data.contacts);
  return (peer: string) => {
    // Spend from waking the clone (interview) belongs to no one person
    if (isWakeRow(peer)) return { name: tr('usage.contacts.wake'), c: null };
    const x = contacts.find((y) => y.account_id === peer);
    return x ? { name: nameOf(x), c: x } : { name: tr('usage.contacts.gone'), c: null };
  };
};

/** Contacts usage: by person */
export function UsageContactsScreen({ navigation, route }: { navigation: any; route: any }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const pc: string = route.params?.pc ?? '';
  const [range, setRange] = useState<Range>(route.params?.range === 'month' ? 'month' : 'week');
  const { c, face, at } = useContactsUsage(pc, range);
  const who = useWho();
  // The wake-clone row shows my own avatar
  const me = usePeople((x) => x.data.me);
  const rangeWord = tr('usage.lastN', { n: range === 'month' ? 30 : 7 });
  return (
    <UsagePage title={tr('usage.contacts.page')} sub={c ? tr('usage.contacts.pageSub', { range: rangeWord, usd: money(c, tr) }) : undefined}>
      <Seg value={range} onChange={setRange} />
      {c === undefined ? null : <UsageNow face={face} at={at} />}
      {c === undefined ? (
        <UCard><Note text={tr(noneKey(face))} /></UCard>
      ) : !c || !c.by_peer.length ? (
        <UCard><Note text={tr('usage.contacts.none')} /></UCard>
      ) : (
        <UCard>
          <RankList
            rows={[...c.by_peer].sort((a, b) => (b.usd ?? 0) - (a.usd ?? 0) || b.tokens - a.tokens)}
            render={(p, w, first) => {
              const x = who(p.peer);
              return (
                <View style={{ flexDirection: 'row', gap: 12, alignItems: 'flex-start' }}>
                  <Avatar name={isWakeRow(p.peer) ? (me?.name ?? x.name) : x.c?.name || x.c?.publicName || x.name} email={x.c?.email} photo={isWakeRow(p.peer) ? me?.avatar : x.c?.avatar} uri={x.c?.publicAvatarUrl} size={36} dim={!x.c && !isWakeRow(p.peer)} style={{ marginTop: first ? 0 : 13 }} />
                  <View style={{ flex: 1 }}>
                    <RankRow name={x.name} sub={p.asks.some((a) => a.ask_id) && !isWakeRow(p.peer) ? tr('usage.contacts.asks', { n: p.asks.filter((a) => a.ask_id).length }) : undefined} usd={p.usd} tokens={p.tokens} width={w} first={first} onPress={isWakeRow(p.peer) ? undefined : () => navigation.navigate('UsageContactsPeer', { pc, range, peer: p.peer })} />
                  </View>
                </View>
              );
            }}
          />
        </UCard>
      )}
      <Text style={{ color: t.textSub, fontSize: 13, lineHeight: 18, marginHorizontal: 20 }}>{tr('usage.contacts.foot')}</Text>
    </UsagePage>
  );
}

/** One person: one row per task (ones you delegated / delegated to you), tap one to open that task */
export function UsageContactsPeerScreen({ navigation, route }: { navigation: any; route: any }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const pc: string = route.params?.pc ?? '';
  const range: Range = route.params?.range === 'month' ? 'month' : 'week';
  const peer: string = route.params?.peer ?? '';
  const { c, face, at } = useContactsUsage(pc, range);
  const rev = useAsks();
  const x = useWho()(peer);
  const p = c?.by_peer.find((y) => y.peer === peer) ?? null;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const rows = useMemo(() => [...(p?.asks ?? [])].sort((a, b) => (b.usd ?? 0) - (a.usd ?? 0) || b.tokens - a.tokens), [p, rev]);
  const open = (id: string) => (canEntrust() ? openAsk(navigation, id) : navigation.navigate('askReview', { id }));
  return (
    <UsagePage title={tr('usage.contacts.peerTitle', { name: x.name, range: tr('usage.lastN', { n: range === 'month' ? 30 : 7 }) })}>
      {c === undefined ? null : <UsageNow face={face} at={at} />}
      {c === undefined ? (
        <UCard><Note text={tr(noneKey(face))} /></UCard>
      ) : rows.length ? (
        <UCard>
          <RankList
            rows={rows}
            render={(a, w, first) => {
              const r = a.ask_id ? askBook()?.asks.get(a.ask_id) : undefined;
              const name = !a.ask_id ? tr('usage.contacts.noAsk') : String(r?.f.fields.title ?? '') || tr('usage.contacts.someAsk');
              const sub = r ? tr(r.mine ? 'usage.contacts.mine' : 'usage.contacts.theirs') : undefined;
              return <RankRow name={name} sub={sub} usd={a.usd} tokens={a.tokens} width={w} first={first} onPress={r ? () => open(r.ask_id) : undefined} />;
            }}
          />
        </UCard>
      ) : (
        <UCard><Note text={tr('usage.contacts.none')} /></UCard>
      )}
      <Text style={{ color: t.textSub, fontSize: 13, lineHeight: 18, marginHorizontal: 20 }}>{tr('usage.contacts.foot')}</Text>
    </UsagePage>
  );
}
