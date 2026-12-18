// Blocked people (reached from the last row of 'Me > Account'): one white card, one row per person (avatar, name, email),
// swipe left to reveal 'Unblock' (the same swipe as the task page; screen-reader users pick the same action with 'Actions' on the row), tapping removes it on the spot.
// No buttons on the row: narrow screens put text first, name and email fill the line. Unblocking does not make them a contact again; add them once more.
import React from 'react';
import { Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { useTheme } from '../../theme/ThemeProvider';
import { Page } from '../../ui/page';
import { ListRow, animateNextLayout, cardStyle } from '../../ui/kit';
import { Avatar } from '../../ui/Avatar';
import { SwipeRow } from '../tasks/SwipeRow';
import { people, usePeople } from '../../people/store.ts';

export function BlockedScreen() {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const list = usePeople((s) => s.data.blocks);
  return (
    <Page title={tr('blocked.row')}>
      {list.length ? (
        <View style={[cardStyle(t), { overflow: 'hidden', paddingHorizontal: 0, paddingVertical: 0 }]}>
          {list.map((b, i) => {
            const name = b.public_profile?.display_name || b.email || '';
            return (
              <SwipeRow key={b.account_id} flat label={tr('blocked.unblock')} onAction={() => (animateNextLayout(), people.unblock(b.account_id))}>
                <ListRow last={i === list.length - 1} minHeight={64}>
                  <Avatar name={b.public_profile?.display_name} email={b.email} uri={b.public_profile?.avatar_url ?? null} size={40} />
                  <View style={{ flex: 1, minWidth: 0 }}>
                    <Text numberOfLines={1} style={{ color: t.text, fontSize: 17, lineHeight: 22 }}>{name}</Text>
                    {b.email && b.email !== name ? <Text numberOfLines={1} style={{ color: t.textSub, fontSize: 14, lineHeight: 19 }}>{b.email}</Text> : null}
                  </View>
                </ListRow>
              </SwipeRow>
            );
          })}
        </View>
      ) : null}
    </Page>
  );
}
