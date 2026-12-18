// One contacts card in the home page 'Needs you': the same white and the same reading as the home page window cards (Row and OpenCard of HomeRows),
// with the other person's small avatar and name '{name} · {project}' added on the first line. Collapsed to one line, tapping expands in place (only one expanded at a time, the home page manages that);
// only 'Agree to add contact' can be finished on the card, for the others the solid orange button goes to that page.
import React, { memo, useEffect, useState } from 'react';
import { AccessibilityInfo, Pressable, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { useTheme } from '../../theme/ThemeProvider';
import { Avatar } from '../../ui/Avatar';
import { BigButton } from '../../ui/buttons';
import { flat, noOrphan, shortProject, shortWhen } from '../../ui/fmt.ts';
import { LATER_W, rowCard, StatusDot, styles } from '../pane/HomeRows';
import { useNavigation } from '@react-navigation/native';
import { animateNextLayout } from '../../ui/kit';
import { Toast } from '../../voice/ui';
import { TOAST_MS } from '../../voice/model';
import { people } from '../../people/store.ts';
import { onCloneToast } from '../../people/cloneApp.ts';
import type { HomeAsk } from './askCards.ts';
import type { Who } from './useHomeAsks.ts';
import { goAsk } from './askNav.ts';
import { PANE_ASKS } from '../ask/nav.ts';
import { setAskLater } from './askLater.ts';

type Props = {
  c: HomeAsk;
  who: Who;
  open: boolean;
  isLater?: boolean;
  onToggle: (id: string) => void;
  onGo: (c: HomeAsk) => void;
  onLater: (c: HomeAsk, on: boolean) => void;
  /** Agree / decline adding a contact: finished on the card */
  onAnswer: (c: HomeAsk, yes: boolean) => void;
};

/** '{name} · {project}', '{name} · web' for someone from the web, only the name for add-contact */
function First({ c, who }: { c: HomeAsk; who: Who }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const time = shortWhen(c.since, Date.now(), tr);
  const where = c.web ? tr('home.ask.web') : c.kind === 'contact' ? '' : shortProject(c.project ?? '');
  return (
    <View style={[styles.top, { gap: 8 }]}>
      <Avatar name={who.face ?? who.name} email={who.email} photo={who.photo} uri={who.uri} size={20} />
      <Text numberOfLines={1} style={[styles.project, { flex: 1, color: t.textSub }]}>
        {[who.name, where].filter(Boolean).join(' · ')}
      </Text>
      {time ? <Text style={[styles.time, { color: t.textSub }]}>{time}</Text> : null}
    </View>
  );
}

function Need({ c }: { c: HomeAsk }) {
  const t = useTheme();
  return (
    <View style={styles.led}>
      <View style={styles.markLine}><StatusDot mark="need" color={t.accentText} /></View>
      <Text numberOfLines={1} style={[styles.sub, { flex: 1, minWidth: 0, color: t.accentText }]}>
        {/* 'Needs you  Accept': same style as the window cards, two spaces in the middle, no dot */}
        <Text style={{ fontWeight: '600' }}>{c.need.replace(' · ', '  ')}</Text>
        {c.gray ? <Text style={{ color: t.textSub }}>{`  ${flat(c.gray)}`}</Text> : null}
      </Text>
    </View>
  );
}

export const HomeAskCard = memo(function HomeAskCard({ c, who, open, isLater, onToggle, onGo, onLater, onAnswer }: Props) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const [down, setDown] = useState(false);
  const [done, setDone] = useState<null | 'yes' | 'no'>(null);
  if (!open) {
    return (
      <Pressable accessibilityRole="button" accessibilityState={{ expanded: false }} accessibilityLabel={[who.name, c.title, c.need, c.gray].filter(Boolean).join('，')} onPress={() => onToggle(c.id)} style={({ pressed }) => [rowCard(t), styles.row, pressed ? { backgroundColor: t.secondary } : null]}>
        <View pointerEvents="none" style={styles.mid}>
          <First c={c} who={who} />
          <Text numberOfLines={2} lineBreakStrategyIOS="standard" style={[styles.title, { color: t.text }]}>{noOrphan(c.title)}</Text>
          <Need c={c} />
        </View>
      </Pressable>
    );
  }
  const press = { onPress: () => onGo(c), onPressIn: () => setDown(true), onPressOut: () => setDown(false) };
  const contact = c.kind === 'contact';
  return (
    <Pressable accessible={false} accessibilityRole="button" unstable_pressDelay={90} {...(contact ? {} : press)} style={[rowCard(t), styles.open, down ? { backgroundColor: t.secondary } : null]}>
      <View style={{ gap: 3 }}>
        <First c={c} who={who} />
        {/* the title of the expanded item gets bolder and bigger (same as an expanded window card) */}
        <Text numberOfLines={2} lineBreakStrategyIOS="standard" style={[styles.openTitle, { color: t.text }]}>{noOrphan(c.title)}</Text>
        <Need c={{ ...c, gray: '' }} />
        {c.head ? <Text lineBreakStrategyIOS="standard" style={[styles.ask, { color: t.text }]}>{c.head}</Text> : null}
      </View>
      {c.lines.length || c.list?.length ? (
        <View style={{ gap: 4 }}>
          {c.lines.map((x, i) => (
            <Text key={i} numberOfLines={3} style={[styles.sub, { color: t.textSub }]}>{x}</Text>
          ))}
          {(c.list ?? []).slice(0, 3).map((x, i) => (
            <View key={`q${i}`} style={styles.askRow}>
              <Text style={[styles.askNo, { color: t.textSub }]}>{i + 1}</Text>
              <Text numberOfLines={1} style={[styles.sub, { flex: 1, color: t.textBody }]}>{x.replace(/\s+/g, ' ').trim()}</Text>
            </View>
          ))}
          {(c.list?.length ?? 0) > 3 ? <Text style={[styles.sub, { color: t.textSub }]}>{tr('home.moreParts', { n: c.list!.length - 3 })}</Text> : null}
        </View>
      ) : null}
      <View style={styles.buttons}>
        {contact ? (
          <>
            <BigButton n={3} label={tr('home.ask.decline')} status={done === 'no' ? 'done' : undefined} disabled={!!done} onPress={() => (setDone('no'), onAnswer(c, false))} style={LATER_W} />
            <BigButton n={1} label={c.go} status={done === 'yes' ? 'done' : undefined} disabled={!!done} feel="done" onPress={() => (setDone('yes'), onAnswer(c, true))} style={{ flex: 1.7 }} />
          </>
        ) : (
          <>
            <BigButton n={3} label={tr(isLater ? 'home.btnBack' : 'home.btnLater')} say={tr(isLater ? 'pane.backToDecide' : 'pane.later')} feel="done" onPress={() => onLater(c, !isLater)} style={LATER_W} />
            <BigButton n={1} label={c.go} onPress={() => onGo(c)} style={{ flex: 1.7 }} />
          </>
        )}
      </View>
    </Pressable>
  );
});

/** One contact card on the home page, wired to where tapping goes, later, agree and decline (the home page only handles ordering and which one is expanded) */
export function HomeAskRow({ c, who, open, isLater, onToggle, onOpen }: { c: HomeAsk; who: Who; open: boolean; isLater?: boolean; onToggle: (id: string) => void; /** iPad two-column: open in the right column */ onOpen?: (name: string, id: string) => void }) {
  const root = useNavigation<any>();
  const nav = onOpen ? { ...root, navigate: (name: string, params?: { id?: string }) => (PANE_ASKS.includes(name) && params?.id ? onOpen(name, params.id) : root.navigate(name, params)) } : root;
  const { t: tr } = useTranslation();
  return (
    <HomeAskCard
      c={c}
      who={who}
      open={open}
      isLater={isLater}
      onToggle={onToggle}
      onGo={(x) => goAsk(nav, x)}
      onLater={(x, on) => (animateNextLayout(), setAskLater(x, on))}
      // tick at once when tapped, sending happens in the background; once agreed it closes and goes into contacts
      // agreeing shows a light hint 'Added' (ask-home-rows 2.2); declining shows nothing, and the other side is not told either
      onAnswer={(x, yes) => void setTimeout(() => (animateNextLayout(), x.request_id && (yes ? (people.accept(x.request_id), showAskToast(tr('home.ask.added'))) : people.decline(x.request_id))), 700)}
    />
  );
}

/** The contact cards inside the expanded 'Handle later': each opens on its own, not competing with the one expanded under 'Needs you' */
export function LaterAsks({ list, who, onOpen }: { list: HomeAsk[]; who: (a: string) => Who; onOpen?: (name: string, id: string) => void }) {
  const [open, setOpen] = useState<string | null>(null);
  return (
    <>
      {list.map((c) => (
        <HomeAskRow key={c.id} c={c} who={who(c.peer)} open={open === c.id} isLater onOpen={onOpen} onToggle={(id) => (animateNextLayout(), setOpen(id))} />
      ))}
    </>
  );
}

// the light hint after finishing on a home card ('Added'): the card closes on the spot, the hint hangs on the home page and disappears by itself after a few seconds
let toastText: string | null = null;
const toastLs = new Set<(s: string | null) => void>();
let toastTimer: ReturnType<typeof setTimeout> | null = null;
function showAskToast(text: string) {
  toastText = text;
  AccessibilityInfo.announceForAccessibility(text);
  toastLs.forEach((l) => l(text));
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => ((toastText = null), toastLs.forEach((l) => l(null))), TOAST_MS);
}
export function HomeAskToast() {
  const [text, setText] = useState(toastText);
  useEffect(() => (toastLs.add(setText), () => void toastLs.delete(setText)), []);
  // after tapping on those clone cards it did not work out, computer asleep (people/cloneApp.ts)
  useEffect(() => onCloneToast(showAskToast), []);
  return <Toast text={text} />;
}
