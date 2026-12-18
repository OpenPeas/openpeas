// Me: "like system settings" layout.
// The device summary comes from the account service's device list; the action log and auto-decide computers are not yet sent to the phone, so they show the empty state.
// When system notifications are off, an extra row under the account card: "Notifications are off, you won't know when your computer needs a decision" plus a "Turn on" button.
import React, { useCallback, useEffect, useState } from 'react';
import { AppState, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Page } from '../../ui/page';
import { txt } from '../../theme/tokens';
import { flat } from '../../ui/fmt.ts';
import { Drop } from '../../ui/gel';
import { Head, UsageDock } from '../pane/HomeRows';
import { useTranslation } from 'react-i18next';
import { Group, Row } from '../../ui/primitives';
import { ConnBanner } from '../../ui/Conn';
import { useLook, useTheme } from '../../theme/ThemeProvider';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useFocusEffect, useIsFocused } from '@react-navigation/native';
import { refreshDevices } from '../../pairing/store.ts';
import { useDevicesView } from '../pairing/ComputersScreen';
import { useSession } from '../../services/session';
import { sync, useAuto, useOpLog, useSyncSeen } from '../../sync/store.ts';
import { logSummary } from './logText.ts';
import { usageSummary } from './usageText.ts';
import { cardStyle, Chevron } from '../../ui/kit';
import { askNotifications, notificationStatus, openNotificationSettings } from '../../push/push.ts';
import { showNotifyRow, type NotifStatus } from '../../push/logic.ts';
import { useVersionText } from './AboutScreen';
import { Avatar } from '../../ui/Avatar';
import { usePeople } from '../../people/store.ts';
import { MyClone } from './MyClone';
import { useToast, Toast } from '../../voice/ui';

/** Whether system notifications are on: re-checked when entering this page and on returning to foreground (coming back from system settings makes the row disappear). */
function useNotifStatus(): [NotifStatus | null, () => void] {
  const [st, setSt] = useState<NotifStatus | null>(null);
  const check = useCallback(() => {
    notificationStatus().then(setSt).catch(() => setSt('unsupported'));
  }, []);
  useFocusEffect(check);
  useEffect(() => {
    const sub = AppState.addEventListener('change', (a) => a === 'active' && check());
    return () => sub.remove();
  }, [check]);
  return [st, check];
}

export function MeScreen({ navigation, route }: { navigation: any; route?: { name?: string } }) {
  const insets = useSafeAreaInsets();
  // When pushed from the top-right avatar on iPad (MeRoot)
  const pushed = route?.name === 'MeRoot';
  const t = useTheme();
  const { t: tr } = useTranslation();
  const { account } = useSession();
  const { view } = useDevicesView();
  const s = useSyncSeen(useIsFocused()); // follow more slowly when not being viewed
  const log = useOpLog();
  const auto = useAuto();
  const [notif, recheckNotif] = useNotifStatus();
  const version = useVersionText();
  // The text to the right of "Settings" follows the choice under "Display": if light or dark was chosen, show that, instead of still saying follow-system
  const look = useLook();
  const settingsValue = look === 'system' ? tr('me.settingsSummary') : tr(look === 'light' ? 'settings.lookLight' : 'settings.lookDark');
  useFocusEffect(
    useCallback(() => {
      if (account) refreshDevices();
      // Numbers in the summary match the sub pages: both go by what the computer replies
      if (s.relayUp) (sync.requestLog(), sync.requestAuto());
    }, [account, s.relayUp]),
  );
  const now = Date.now();
  const autoValue = !auto ? tr('me.autoEmpty') : auto.enabled ? tr('me.autoOn', { a: auto.today.allowed, d: auto.today.denied }) : tr('me.autoOff');
  // Name defaults to the email prefix; old sessions that never stored an email only show "OpenPeas"
  // Account card: the name and avatar the user set; if no name is set yet, fall back to the part of the email before the @
  const me = usePeople((p) => p.data.me);
  // No photo yet: the second line of the account card says "Add a photo", tapping goes to the account page where one can be added (that block of the account page also only exists once Contacts is available)
  const noPhoto = usePeople((p) => p.server === 'ok' && p.loaded && !p.data.me?.avatar);
  const [toast, say] = useToast();
  const name = me?.name || (account?.email ? account.email.split('@')[0] : 'OpenPeas');
  const computersValue = !account
    ? undefined
    : !view
      ? undefined
      : view.counts.pcs === 0
        ? tr('me.computersNone')
        : tr('me.computersSummary', { n: view.counts.pcs, online: view.online, phones: view.counts.phones });
  const body = (
    <>
      <Pressable accessibilityRole="button" onPress={() => (account ? navigation.navigate('Account') : navigation.navigate('Login'))} style={({ pressed }) => [cardStyle(t), styles.account, pressed ? { backgroundColor: t.secondary } : null]}>
        {/* Own photo; if none, the first letter of the name (light orange background, dark orange letter, like the system Contacts without a photo) */}
        <Avatar name={me?.name || name} email={account?.email} photo={me?.avatar} size={56} />
        <View style={{ flex: 1, gap: 1 }}>
          <Text numberOfLines={1} style={{ color: t.text, ...txt.big }}>{account ? name : tr('pairing.loginTitle')}</Text>
          <Text style={{ color: account && noPhoto ? t.accentText : t.textSub, ...txt.sub, ...(account && noPhoto ? { fontWeight: '600' as const } : null) }}>{account && noPhoto ? tr('profileSetup.addPhoto') : account ? tr(account.method === 'apple' ? 'me.viaApple' : account.method === 'google' ? 'me.viaGoogle' : 'me.viaEmail') : tr('pairing.withEmail')}</Text>
        </View>
        <Chevron />
      </Pressable>

      {/* Computer offline is shown at the top of every tab, same as Pane; if no computer is connected yet, do not show "Connecting to computer..." */}
      {s.configured ? <ConnBanner s={{ ...s, loaded: !!s.ledger }} /> : null}

      {showNotifyRow(notif) ? (
        <View style={[cardStyle(t), styles.notify]}>
          <Text style={{ color: t.text, ...txt.body, fontWeight: '600', flex: 1 }}>{tr('me.notifyOff')}</Text>
          <Drop
            warm
            label={tr('me.notifyOpen')}
            hitSlop={10}
            // Never asked: show the system notification permission prompt directly; already denied: the system won't prompt again, so go to the CouchShip notification settings in system settings
            onPress={async () => {
              if (notif === 'undetermined') {
                await askNotifications();
                recheckNotif();
              } else openNotificationSettings();
            }}
          />
        </View>
      ) : null}

      {/* This row only exists if the clone has been woken up */}
      <MyClone name={me?.name || name} email={account?.email} photo={me?.avatar} say={say} />

      <Group>
        <Row title={tr('me.usage')} subtitle={usageSummary(s.computers, tr)} onPress={() => navigation.navigate('Usage')} big />
        <Row
          big
          title={tr('me.computers')}
          subtitle={computersValue && flat(computersValue)}
          // If no computer is connected at all, go straight to connecting one
          onPress={() => navigation.navigate(view && view.counts.pcs === 0 ? 'ConnectComputer' : 'Computers', { from: tr('tab.me') })}
          last
        />
      </Group>
      <Group>
        <Row title={tr('me.log')} subtitle={flat(logSummary(log, now, tr))} onPress={() => navigation.navigate('Log')} big />
        <Row title={tr('me.auto')} subtitle={flat(autoValue)} onPress={() => navigation.navigate('Auto')} last big />
      </Group>
      <Group>
        <Row title={tr('me.settings')} subtitle={settingsValue} onPress={() => navigation.navigate('Settings')} big />
        {/* About: version number, help, contact us, privacy policy, terms of use, open-source licenses */}
        <Row title={tr('me.about')} subtitle={version} onPress={() => navigation.navigate('About')} last big />
      </Group>
      {/* Sign out is in the "Account" sub page, so the main page no longer has a row for it */}
    </>
  );
  // Opened from the top-right avatar on iPad: a normal page; on phone it is the fourth tab, with the same header as Home, Today, and Tasks
  if (pushed) return <Page title={tr('me.title')} toast={toast}>{body}</Page>;
  return (
    <View style={{ flex: 1, backgroundColor: t.grouped }}>
      <ScrollView contentInsetAdjustmentBehavior="never" contentContainerStyle={[styles.wrap, { paddingTop: insets.top + 8 }]}>
        <Head first title={tr('me.title')} />
        {body}
      </ScrollView>
      {/* Only the status-bar-height strip of background at the top ("+ New task" is only on Home); on iPad wide screen a normal page opened from the avatar has none */}
      <UsageDock top={insets.top} rows={0}><View /></UsageDock>
      <Toast text={toast} top={insets.top + 60} />
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { paddingBottom: 110, gap: 12, paddingHorizontal: 16 },
  account: { flexDirection: 'row', alignItems: 'center', gap: 14, minHeight: 84, paddingVertical: 14, paddingLeft: 16, paddingRight: 16 },
  notify: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 14, paddingLeft: 18, paddingRight: 14 },
});
