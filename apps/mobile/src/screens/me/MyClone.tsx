// The "My clone" row in "Me" (mockups PhoneMe, PhoneMeStates): just one online/offline switch.
// Online: clear avatar, small green dot at bottom right; offline: avatar greyed; if the computer the clone lives on is off: the switch is grey and untappable, says "Computer offline", and picks up my earlier choice when the computer is back.
// If the clone was never woken on a computer: the whole row is hidden. Flipping changes immediately; if it fails, flip back and say so.
import React, { useCallback } from 'react';
import { Pressable, StyleSheet, Switch, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { useFocusEffect } from '@react-navigation/native';
import { useTheme } from '../../theme/ThemeProvider';
import { txt } from '../../theme/tokens';
import { Avatar } from '../../ui/Avatar';
import { Group } from '../../ui/primitives';
import { haptic } from '../../ui/native';
import { usePeople } from '../../people/store.ts';
import { clone, refreshClone, useCloneLook } from '../../people/cloneApp.ts';

export function MyClone({ name, email, photo, say }: { name: string; email?: string | null; photo?: string | null; say: (s: string) => void }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const look = useCloneLook();
  const picked = usePeople((s) => !!s.data.clone?.online);
  const approval = usePeople((s) => s.data.clone?.approval !== false);
  const [asking, setAsking] = React.useState<boolean | null>(null);
  // Computer updated and the server copy caught up: no longer show what I just flipped
  React.useEffect(() => setAsking(null), [approval]);
  useFocusEffect(useCallback(() => void refreshClone(), []));
  if (look === 'unknown' || look === 'asleep') return null;
  const off = look === 'pcOffline' || look === 'pcOff';
  const flip = (on: boolean) => {
    haptic('pick');
    void clone.setOnline(on).then((why) => why && say(why));
  };
  return (
    <Group>
      {/* Tapping elsewhere on this row does not navigate; when the computer is offline, tapping anywhere says why it cannot be turned on */}
      <Pressable accessible={false} accessibilityRole="button" disabled={!off} onPress={() => say(tr('me.cloneNoPc'))} style={styles.row}>
        <View>
          <Avatar name={name} email={email} photo={photo} size={44} dim={look !== 'online'} />
          {look === 'online' ? <View style={[styles.dot, { backgroundColor: t.green, borderColor: t.card }]} /> : null}
        </View>
        <View style={{ flex: 1, gap: 1 }}>
          <Text style={{ color: t.text, ...txt.body, fontWeight: '600' }}>{tr('me.clone')}</Text>
          <Text style={{ color: off ? t.textFaint : t.textSub, ...txt.sub }}>{tr(off ? 'me.clonePcOff' : look === 'online' ? 'me.cloneOn' : 'me.cloneOff')}</Text>
        </View>
        <View pointerEvents={off ? 'none' : 'auto'}>
          <Switch value={off ? picked : look === 'online'} disabled={off} onValueChange={flip} accessibilityLabel={tr('me.clone')} accessibilityState={{ disabled: off, checked: off ? picked : look === 'online' }} />
        </View>
      </Pressable>
      {/* "People who come need your approval to chat": setting is stored on the computer, grey when the computer is offline; changes immediately when flipped; also editable from the phone */}
      <Pressable accessible={false} accessibilityRole="button" disabled={!off} onPress={() => say(tr('me.cloneNoPcChange'))} style={styles.ask}>
        <View style={{ flex: 1, gap: 2 }}>
          <Text style={{ color: off ? t.textFaint : t.text, ...txt.body }}>{tr('me.cloneApproval')}</Text>
          <Text style={{ color: t.textSub, ...txt.sub }}>{tr('me.cloneApprovalNote')}</Text>
        </View>
        <View pointerEvents={off ? 'none' : 'auto'}>
          <Switch
            value={asking ?? approval}
            disabled={off}
            onValueChange={(on) => {
              haptic('pick');
              setAsking(on);
              if (!clone.approval(on)) setAsking(null);
            }}
            accessibilityLabel={tr('me.cloneApproval')}
          />
        </View>
      </Pressable>
    </Group>
  );
}

const styles = StyleSheet.create({
  row: { minHeight: 72, flexDirection: 'row', alignItems: 'center', gap: 14, paddingVertical: 12, paddingLeft: 16, paddingRight: 16 },
  ask: { minHeight: 60, flexDirection: 'row', alignItems: 'center', gap: 14, paddingVertical: 12, paddingLeft: 16, paddingRight: 16 },
  dot: { position: 'absolute', right: -1, bottom: -1, width: 14, height: 14, borderRadius: 7, borderWidth: 2 },
});
