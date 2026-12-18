// A new device asking for contacts and chat history (no mockups, written to the spec):
// - Old phone: on the home page 'Needs you' one card per device, tap 'Check' to open the check screen, one thing per screen: before the number arrives one line plus a spinner, after it big 6 digits and two buttons;
//     tapping 'Same, allow' closes the card on the spot and returns home, in the background signs the list, hands over the key, fills in the history (if it did not become a card it comes back); tapping 'Not the same' closes the card and this screen changes to the line 'This time it did not give ...'.
// - New device: one line at the top of the contacts page 'On your {old device name} tap allow ...', and after the old device starts checking, the same 6-digit number appears below.
// Send and receive are in people/core.ts (checkJoin, allowJoin, denyJoin, startJoin, joinWait), state is in joins and joinWait of people/store.ts.
import { CONTACT_EMAIL } from '../me/aboutModel.ts';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { useFocusEffect, useNavigation } from '@react-navigation/native';
import { useTheme } from '../../theme/ThemeProvider';
import { Page } from '../../ui/page';
import { noOrphan } from '../../ui/fmt.ts';
import { cardStyle, PillButton } from '../../ui/kit';
import { people, pullPeopleNow, usePeople } from '../../people/store.ts';
import { showCode } from '../../people/deviceJoin.ts';

/** How often to fetch the mailbox while waiting for the other side to produce the number or for permission (works even if the doorbell did not come) */
const POLL_MS = 3000;
function usePolling(on: boolean) {
  useEffect(() => {
    if (!on) return;
    pullPeopleNow();
    const timer = setInterval(pullPeopleNow, POLL_MS);
    return () => clearInterval(timer);
  }, [on]);
}

/** Cards on the old phone's home page 'Needs you': one per new device, ordered by time */
export function JoinCards() {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const nav = useNavigation<any>();
  const joins = usePeople((s) => s.joins);
  useFocusEffect(useCallback(() => void people.refreshJoins(), []));
  if (!joins.length) return null;
  return (
    <>
      {joins.map((j) => (
        <View key={j.id} style={[cardStyle(t), styles.card]}>
          <Text style={[styles.title, { color: t.text }]}>{tr('deviceJoin.cardTitle', { name: j.name })}</Text>
          <Text style={[styles.body, { color: t.textSub }]}>{noOrphan(tr('deviceJoin.cardBody'))}</Text>
          <PillButton
            label={tr('deviceJoin.check')}
            kind="primary"
            compact
            style={{ alignSelf: 'flex-start', marginTop: 6 }}
            onPress={() => {
              void people.checkJoin(j.id);
              nav.navigate('DeviceJoin', { id: j.id });
            }}
          />
        </View>
      ))}
    </>
  );
}

/** Check screen (old phone): one thing per screen */
export function DeviceJoinScreen({ navigation, route }: { navigation: any; route: any }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const id: string = route.params?.id;
  const card = usePeople((s) => s.joins.find((j) => j.id === id));
  // after the card closes this screen still has to write the name (the line after tapping 'Not the same')
  const name = useRef(card?.name ?? '');
  if (card?.name) name.current = card.name;
  const [denied, setDenied] = useState(false);
  const code = card?.state === 'confirm' ? card.code : undefined;
  usePolling(!!card && !code && !denied);
  useFocusEffect(useCallback(() => void people.checkJoin(id), [id]));
  // handled elsewhere, or the new device left: no need to stay on this screen either
  useEffect(() => {
    if (!card && !denied) navigation.goBack();
  }, [card, denied, navigation]);

  if (denied)
    return (
      <Page title="">
        <Text style={[styles.lead, { color: t.text }]}>{noOrphan(tr('deviceJoin.denied'))}</Text>
      </Page>
    );
  if (!card) return <Page title="">{null}</Page>;
  const n = name.current;
  return (
    <Page title="">
      {code ? (
        <>
          <Text style={[styles.lead, { color: t.text }]}>{tr('deviceJoin.same', { name: n })}</Text>
          <Text accessibilityLabel={code.split('').join(' ')} style={[styles.code, { color: t.text }]}>
            {showCode(code)}
          </Text>
          <PillButton
            label={tr('deviceJoin.allow')}
            kind="primary"
            feel="done"
            onPress={() => {
              void people.allowJoin(id);
              navigation.goBack();
            }}
          />
          <PillButton
            label={tr('deviceJoin.deny')}
            feel="warn"
            onPress={() => {
              setDenied(true);
              void people.denyJoin(id);
            }}
          />
          <Text style={[styles.foot, { color: t.textSub }]}>{noOrphan(tr('deviceJoin.footnote', { name: n }))}</Text>
        </>
      ) : (
        <>
          <Text style={[styles.lead, { color: t.text }]}>{noOrphan(tr('deviceJoin.waitCode', { name: n }))}</Text>
          <ActivityIndicator style={{ marginTop: 24 }} />
        </>
      )}
    </Page>
  );
}

/** New device whose account-key device is still an old version from before unified ID: ask them to update it; if that device is gone, email us ('Reset with email' is not built yet) */
export function JoinOldLine() {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const w = usePeople((s) => s.joinOld);
  if (!w) return null;
  return (
    <View style={[cardStyle(t), styles.card]} accessibilityLiveRegion="polite">
      <Text style={[styles.body, { color: t.text }]}>{noOrphan(tr('deviceJoin.oldWait', { name: w.oldName }))}</Text>
      <Text style={[styles.body, { color: t.textSub, marginTop: 4 }]}>{noOrphan(tr('deviceJoin.oldGone', { mail: CONTACT_EMAIL }))}</Text>
    </View>
  );
}

/** New device: the line at the top of the contacts page (after the old device starts checking, the same 6-digit number appears below) */
export function JoinWaitLine() {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const w = usePeople((s) => s.joinWait);
  const nav = useNavigation<any>();
  usePolling(!!w && w.state !== 'denied');
  if (!w) return null;
  if (w.state === 'denied')
    return (
      <View style={[cardStyle(t), styles.card]} accessibilityLiveRegion="polite">
        <Text style={[styles.body, { color: t.text }]}>{noOrphan(tr('deviceJoin.newRefused', { name: w.oldName }))}</Text>
      </View>
    );
  const code = w.state === 'code' ? w.code : undefined;
  return (
    <View style={[cardStyle(t), styles.card]} accessibilityLiveRegion="polite">
      <Text style={[styles.body, { color: t.text }]}>{noOrphan(tr('deviceJoin.newWait', { name: w.oldName }))}</Text>
      {/* the original device is gone: with a recovery code, get it back at once (unified ID, block 4) */}
      <Text accessibilityRole="link" onPress={() => nav.navigate('RecoverWords')} style={[styles.body, { color: t.accentText, fontWeight: '600', marginTop: 4 }]}>{tr('recover.entry')}</Text>
      {code ? (
        <>
          <Text accessibilityLabel={code.split('').join(' ')} style={[styles.code, { color: t.text, marginVertical: 6 }]}>
            {showCode(code)}
          </Text>
          <Text style={[styles.body, { color: t.textSub }]}>{noOrphan(tr('deviceJoin.newCode', { name: w.oldName }))}</Text>
        </>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  card: { gap: 4, paddingVertical: 14, paddingHorizontal: 16 },
  title: { fontSize: 17, lineHeight: 22, fontWeight: '600' },
  body: { fontSize: 15, lineHeight: 20 },
  lead: { fontSize: 20, lineHeight: 26, fontWeight: '600', textAlign: 'center', marginTop: 24 },
  code: { fontSize: 44, lineHeight: 52, fontWeight: '600', textAlign: 'center', letterSpacing: 2, fontVariant: ['tabular-nums'], marginVertical: 16 },
  foot: { fontSize: 13, lineHeight: 18, textAlign: 'center', marginTop: 8 },
});
