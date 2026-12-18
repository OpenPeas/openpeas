// The question of whether to turn on notifications on the "Connected" and "Added" screens.
// Only shown when the system has not asked yet; "Turn on notifications" pops up the system notification permission, "Later" just closes it.
import React, { useEffect, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { useTheme } from '../../theme/ThemeProvider';
import { Button } from '../../ui/primitives';
import { askNotifications, notificationStatus } from '../../push/push.ts';
import { shouldAskNotifications } from '../../push/logic.ts';

/** null: still checking; true: should ask; false: no need to ask */
export function useShouldAskNotifications(): boolean | null {
  const [ask, setAsk] = useState<boolean | null>(null);
  useEffect(() => {
    let live = true;
    notificationStatus().then((s) => live && setAsk(shouldAskNotifications(s)));
    return () => {
      live = false;
    };
  }, []);
  return ask;
}

/** The notification card gets two buttons (replacing the old "OK"). Either one calls onDone. */
export function NotifyCard({ onDone }: { onDone: () => void }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const [busy, setBusy] = useState(false);
  return (
    <>
      <View style={[styles.card, { backgroundColor: t.grouped }]}>
        <Text style={{ color: t.text, fontSize: 17, lineHeight: 23, fontWeight: '600' }}>{tr('pairing.notifyTitle')}</Text>
        <Text style={{ color: t.textSub, fontSize: 15, lineHeight: 21 }}>{tr('pairing.notifyBody')}</Text>
      </View>
      <Button
        label={tr('pairing.notifyOn')}
        disabled={busy}
        onPress={async () => {
          setBusy(true);
          await askNotifications();
          setBusy(false);
          onDone();
        }}
        style={{ alignSelf: 'stretch', marginTop: 6 }}
      />
      <Button label={tr('pairing.notifyLater')} kind="secondary" disabled={busy} onPress={onDone} style={{ alignSelf: 'stretch' }} />
    </>
  );
}

const styles = StyleSheet.create({
  card: { alignSelf: 'stretch', borderRadius: 22, borderCurve: 'continuous', padding: 18, gap: 4, marginTop: 8 },
});
