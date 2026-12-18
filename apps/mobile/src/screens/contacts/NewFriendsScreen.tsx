// New friends (one card per person who requested to add me; agree and decline are tapped on the card).
// Reached from the button left of '+' at top right of the contacts page. When all are handled it stays on this page with the line 'No new requests'.
import React, { useCallback, useMemo, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { useFocusEffect } from '@react-navigation/native';
import { useTheme } from '../../theme/ThemeProvider';
import { radius } from '../../theme/tokens';
import { useToast } from '../../voice/ui';
import { Avatar } from '../../ui/Avatar';
import { animateNextLayout, DELIVERED_HOLD_MS, OfflineBanner, PillButton } from '../../ui/kit';
import { Empty, Page } from '../../ui/page';
import { requestFace, requestName, sortRequests } from '../../people/model.ts';
import type { RequestRow } from '../../people/api.ts';
import { people, refreshPeople, usePeople } from '../../people/store.ts';

export function NewFriendsScreen() {
  const { t: tr } = useTranslation();
  const rows = usePeople((s) => s.data.requests);
  const offline = usePeople((s) => s.offline);
  const list = useMemo(() => sortRequests(rows), [rows]);
  const [note, setNote] = useToast();
  useFocusEffect(useCallback(() => void refreshPeople(), []));
  return (
    <Page title={tr('newFriends.title')} toast={note}>
      {offline ? <OfflineBanner title={tr('contacts.offline')} /> : null}
      {list.map((r) => (
        <RequestCard key={r.request_id} r={r} onDeclined={() => setNote(tr('contacts.declined'))} />
      ))}
      {list.length ? null : <Empty title={tr('newFriends.none')} />}
    </Page>
  );
}

/** One request: a light orange card with avatar, '{name} wants to add you as a contact', email, the reason (at most 3 lines, tap the blank area to expand), agree and decline */
function RequestCard({ r, onDeclined }: { r: RequestRow; onDeclined: () => void }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const [accepted, setAccepted] = useState(false);
  const [all, setAll] = useState(false);
  const name = requestName(r);
  // 'came from your link' is only written for the public web address; a code scanned from the clone's name card (public_name) is an in-person add, so not written
  const web = r.via === 'public_link';
  const accept = () => {
    setAccepted(true);
    setTimeout(() => (animateNextLayout(), people.accept(r.request_id)), DELIVERED_HOLD_MS);
  };
  return (
    <Pressable accessibilityRole={r.note ? 'button' : undefined} accessibilityState={r.note ? { expanded: all } : undefined} onPress={r.note ? () => setAll(!all) : undefined} style={[styles.request, { backgroundColor: t.option }]}>
      <View style={{ flexDirection: 'row', gap: 12, alignItems: 'flex-start' }}>
        <Avatar name={name} email={r.from_email} photo={requestFace(r)?.photo} uri={r.public_profile?.avatar_url ?? null} size={44} />
        <View style={{ flex: 1, gap: 2 }}>
          <Text style={{ color: t.text, fontSize: 17, lineHeight: 22, fontWeight: '600' }}>{tr('contacts.requestTitle', { name })}</Text>
          {web ? <Text style={{ color: t.textSub, fontSize: 13, lineHeight: 17 }}>{tr('contacts.fromLink')}</Text> : null}
          {r.from_email ? <Text style={{ color: t.textSub, fontSize: 15, lineHeight: 20 }}>{r.from_email}</Text> : null}
          {r.note ? <Text numberOfLines={all ? undefined : 3} style={{ color: t.textBody, fontSize: 15, lineHeight: 21, marginTop: 4 }}>{`“${r.note}”`}</Text> : null}
        </View>
      </View>
      <View style={{ flexDirection: 'row', gap: 10, marginTop: 12 }}>
        {accepted ? (
          <PillButton label={tr('contacts.accepted')} status="done" style={{ flex: 1 }} />
        ) : (
          <>
            <PillButton kind="primary" feel="done" label={tr('contacts.accept')} onPress={accept} style={{ flex: 1 }} />
            <PillButton label={tr('contacts.decline')} feel="done" onPress={() => (animateNextLayout(), people.decline(r.request_id), onDeclined())} style={{ flex: 1 }} />
          </>
        )}
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  request: { borderRadius: radius.card, borderCurve: 'continuous', padding: 16 },
});
