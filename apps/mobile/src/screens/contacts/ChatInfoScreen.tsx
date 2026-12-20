// Chat info (tap '···' at the top right of a one-person chat):
// his avatar and name on top (tap for the profile); search chat history; mute, pin; how his work is let through; finished and ignored things; make his clone forget me; clear chat history; report.
// The profile page keeps only who he is, nickname, block and delete.
import React, { useState } from 'react';
import { StyleSheet, Switch, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { useTheme } from '../../theme/ThemeProvider';
import { useToast } from '../../voice/ui';
import { Page } from '../../ui/page';
import { Group, Row } from '../../ui/primitives';
import { useConfirm } from '../../ui/kit';
import { haptic } from '../../ui/native';
import { Avatar } from '../../ui/Avatar';
import { mutedFromNotify, nameOf, notifyFromMuted } from '../../people/model.ts';
import { people, usePeople } from '../../people/store.ts';
import { isWeb } from '../../people/repo.ts';
import { ProfileAskRows, useAskCounts } from '../ask/ignoredScreen';
import { ForgetMe } from './ForgetMe';
import { ReportSheet, TakeModeSheet } from './ContactProfileScreen';

export function ChatInfoScreen({ navigation, route }: { navigation: any; route: any }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const id: string = route.params?.id;
  const c = usePeople((s) => s.data.contacts.find((x) => x.account_id === id));
  const counts = useAskCounts(id);
  const confirm = useConfirm();
  const [modeOpen, setModeOpen] = useState(false);
  const [reportOpen, setReportOpen] = useState(false);
  const [toast, say] = useToast();

  if (!c) return <Page title="">{null}</Page>;
  const name = nameOf(c);
  const gone = c.reach === 'unreachable' || !!c.web?.gone;
  const muted = mutedFromNotify(c.notify);
  const sub = c.remark ? c.name || c.publicName : c.email;

  const clear = async () => {
    const ok = await confirm({ title: tr('chatInfo.clearTitle', { name }), body: tr('chatInfo.clearBody', { name }), confirm: tr('chatInfo.clearConfirm'), cancel: tr('contactProfile.think'), feel: 'done' });
    if (!ok) return;
    say(tr((await people.clearTalk(id)) ? 'chatInfo.cleared' : 'chatInfo.clearFailed'));
  };

  return (
    <View style={{ flex: 1 }}>
      <Page title={tr('chatInfo.title')} toast={toast}>
        {/* who he is: tap for the profile page */}
        <Group>
          <Row title={name} subtitle={sub && sub !== name ? sub : undefined} leading={<Avatar name={c.name || c.publicName} email={c.email} photo={c.avatar} uri={c.publicAvatarUrl} size={48} dim={gone} />} onPress={() => navigation.navigate('ContactProfile', { id })} last big />
        </Group>

        <Group>
          <Row title={tr('chatInfo.search')} onPress={() => navigation.navigate('ChatSearch', { id })} last />
        </Group>

        <View style={{ gap: 6 }}>
          <Group>
            {/* not for people from the web: their messages are not loud anyway while the clone is online */}
            {c.web || gone ? null : <Row title={tr('contactProfile.mute')} chevron={false} right={<Switch value={muted} onValueChange={(v) => (haptic('pick'), people.setNotify(id, notifyFromMuted(v)))} accessibilityLabel={tr('contactProfile.mute')} />} />}
            <Row title={tr('chatInfo.pin')} chevron={false} right={<Switch value={!!c.pinned} onValueChange={(v) => (haptic('pick'), people.setPinned(id, v))} accessibilityLabel={tr('chatInfo.pin')} />} last />
          </Group>
          {c.web || gone ? null : <Text style={[styles.note, { color: t.textSub }]}>{tr('contactProfile.muteNote', { name })}</Text>}
        </View>

        {/* how work he sends is let through: chosen on the first acceptance, changeable here; 'not chosen yet' if never chosen */}
        {c.web || c.webOnly || gone ? null : (
          <View style={{ gap: 6 }}>
            <Group>
              <Row title={tr('contactProfile.takeMode')} value={c.takeMode ? tr(`ask.in.takeMode.${c.takeMode}`) : tr('contactProfile.takeModeNone')} onPress={() => setModeOpen(true)} last />
            </Group>
            <Text style={[styles.note, { color: t.textSub }]}>{tr('contactProfile.takeModeNote', { name })}</Text>
          </View>
        )}

        {/* finished and ignored things: the whole group is hidden when there are none */}
        {counts.done || counts.ignored ? (
          <Group>
            <ProfileAskRows peer={id} navigation={navigation} />
          </Group>
        ) : null}

        <ForgetMe peer={id} name={name} />

        <Group>
          {/* a web conversation is kept on the server and would come back after clearing: not offered */}
          {isWeb(id) ? null : <Row title={tr('chatInfo.clear')} danger onPress={clear} chevron={false} />}
          <Row title={tr('contactProfile.report')} onPress={() => setReportOpen(true)} chevron={false} last />
        </Group>
      </Page>

      <TakeModeSheet visible={modeOpen} name={name} mode={c.takeMode} onPick={(m) => (haptic('pick'), void people.setTakeMode(id, m), setModeOpen(false))} onDismiss={() => setModeOpen(false)} />
      <ReportSheet
        visible={reportOpen}
        name={name}
        accountId={id}
        onDismiss={() => setReportOpen(false)}
        onSent={(alsoBlock) => {
          setReportOpen(false);
          if (alsoBlock) {
            people.block(id);
            return navigation.popToTop();
          }
          say(tr('contactProfile.reportSent'));
        }}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  note: { fontSize: 14, lineHeight: 19, paddingHorizontal: 18 },
});
