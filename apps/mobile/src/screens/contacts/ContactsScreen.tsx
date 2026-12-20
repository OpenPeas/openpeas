// Contacts (second tab): 'Contacts' on top and a '+' button;
// when the clone is off, a dark green card that cannot be tapped; when someone requests to add me, 'New friends' and a few people appear left of '+', tapping goes to a separate page (NewFriendsScreen); everyone is in one white card, one per row, separated by thin lines;
// when there is nobody, one 'Add contact' button and then my QR code card. On open the local copy is shown first, with no full-page spinner.
// First visit of an old user with no name set (or who must first agree to the new user agreement): the whole page first becomes 'What is your name?'.
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { AppState, Pressable, RefreshControl, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { useFocusEffect, useIsFocused } from '@react-navigation/native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTheme } from '../../theme/ThemeProvider';
import { font, radius, space } from '../../theme/tokens';
import { noOrphan } from '../../ui/fmt.ts';
import { LEFT_COLUMN, paneNav, Readable, useWide } from '../../ui/layout.ts';
import { Avatar } from '../../ui/Avatar';
import { Drop } from '../../ui/gel';
import { RowMenu, Sym } from '../../ui/native';
import { animateNextLayout, cardStyle, OfflineBanner, PillButton } from '../../ui/kit';
import { Empty } from '../../ui/page';
import { UsageDock, styles as homeStyles } from '../pane/HomeRows';
import { inChatList, lastLineText, listTime, matches, nameOf, SEARCH_FROM, sortContacts, mutedFromNotify, notifyFromMuted, type ContactView } from '../../people/model.ts';
import { needsProfile, people, refreshPeople, usePeople } from '../../people/store.ts';
import { AddContactHost } from './AddContactSheet';
import { MyCodeCard } from './MyCodeCard';
import { ProfileSetupScreen } from './ProfileSetupScreen';
import { openContact, useWakeCard } from './nav';
import { clone } from '../../people/cloneApp.ts';
import { listed } from '../../people/clone.ts';
import { JoinOldLine, JoinWaitLine } from './DeviceJoin';
import { ContactChatScreen } from './ContactChatScreen';
import { useCloneNotices } from './cloneNotices.ts';
import { SwipeRow } from '../tasks/SwipeRow';

export function ContactsScreen({ navigation }: { navigation: any }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const insets = useSafeAreaInsets();
  const s = usePeople();
  const [q, setQ] = useState('');
  const [pulling, setPulling] = useState(false);
  // search box for more than 20 people: normally hidden, revealed by pulling down past the top (like a system list; when there are many people); hidden again after leaving the page if not searching
  const [findOpen, setFindOpen] = useState(false);
  const many = s.data.contacts.length >= SEARCH_FROM;
  const reveal = () => many && !findOpen && (animateNextLayout(), setFindOpen(true));
  const wake = useWakeCard();
  // people from the web and people I added are in the same list; one row per person (people/clone.ts listed)
  // a chat deleted by swiping left stays off the list until something new comes (inChatList)
  const contacts = useMemo(() => listed(s.data.contacts).filter(inChatList), [s.data.contacts]);
  // iPad // iPad wide screen two columns (like the home page): contacts on the left, the chat with the person opened on the right; before anyone is tapped, one grey line on the right
  const wide = useWide();
  const focused = useIsFocused();
  const [sel, setSel] = useState<string | null>(null);

  useFocusEffect(
    useCallback(() => {
      void refreshPeople();
      return () => setFindOpen(false);
    }, []),
  );
  useEffect(() => {
    const sub = AppState.addEventListener('change', (a) => a === 'active' && void refreshPeople());
    return () => sub.remove();
  }, []);

  const list = useMemo(() => sortContacts(contacts).filter((c) => matches(c, q)), [contacts, q]);
  const now = Date.now();
  // Intros and unanswered questions from my clone's chats: not on the home page, added to that person's count here
  const notices = useCloneNotices();
  // when a new device is still waiting for permission or needs to update, nothing else is shown on this page, and this does not show either
  const asking = s.joinWait || s.joinOld || s.keys === 'update' ? 0 : s.data.requests.length;

  // the person in the right column was deleted or blocked: back to the grey line
  const shown = sel && contacts.some((c) => c.account_id === sel) ? sel : null;
  // two columns only when there are people to tap; with nobody, a new device waiting, a server too old, or an update needed, use one centered column (otherwise half the screen on the right is empty and the left text is squeezed into 380 width)
  const pickable = s.data.contacts.length > 0 && !s.joinWait && !s.joinOld && s.server !== 'old' && s.keys !== 'update';
  if (needsProfile(s, 'contacts')) return <ProfileSetupScreen inTab />;

  const head = (
    <View style={styles.titleRow}>
      <Text accessibilityRole="header" style={[homeStyles.headText, { color: t.text }]}>{tr('contacts.title')}</Text>
      {s.server === 'old' ? null : (
        <View style={styles.tools}>
          {asking ? <NewFriends n={asking} onPress={() => navigation.navigate('NewFriends')} /> : null}
          <Drop height={40} say={tr('contacts.add')} onPress={() => navigation.navigate('AddContact')} style={{ width: 40 }} icon={<Sym name="plus" else="plus" size={17} color={t.text} />} />
        </View>
      )}
    </View>
  );

  let body: React.ReactNode;
  if (s.server === 'old') body = <Empty title={tr('contacts.serverOldTitle')} body={tr('contacts.serverOldBody')} />;
  else if (s.keys === 'update') body = <Empty title={tr('contacts.updateTitle')} />;
  else if (s.joinOld)
    // the device holding the account key is an old version with no identity record: same as the previous screen, one thing per screen, keep only this line
    body = (
      <>
        {s.offline ? <OfflineBanner title={tr('contacts.offline')} /> : null}
        <JoinOldLine />
      </>
    );
  else if (s.joinWait)
    // this is a new device waiting for me to tap allow on another device (one thing per screen, keep only this line);
    // 'Add contact', my code, and the card for awakening the clone are all hidden (contacts have not arrived yet, and showing them would look like nobody exists)
    body = (
      <>
        {s.offline ? <OfflineBanner title={tr('contacts.offline')} /> : null}
        <JoinWaitLine />
      </>
    );
  else {
    const empty = s.loaded && s.data.contacts.length === 0;
    body = (
      <>
        {s.offline ? <OfflineBanner title={tr('contacts.offline')} /> : null}
        {wake ? <WakeCard /> : null}
        {empty ? (
          <EmptyContacts onAdd={() => navigation.navigate('AddContact')} onMyCode={() => navigation.navigate('MyCode')} />
        ) : (
          <>
            {many && (findOpen || q) ? <Search q={q} setQ={setQ} /> : null}
            {list.length ? (
              <View style={[cardStyle(t), { overflow: 'hidden' }]}>
                {list.map((c, i) => (
                  <ContactLine key={c.account_id} c={c} extra={notices[c.account_id] ?? 0} now={now} last={i === list.length - 1} selected={wide && pickable && c.account_id === shown} onPress={() => (wide ? setSel(c.account_id) : openContact(navigation, c.account_id))} onMenu={(id) => (id === 'profile' ? navigation.navigate('ContactProfile', { id: c.account_id }) : id === 'pin' ? people.setPinned(c.account_id, !c.pinned) : people.setNotify(c.account_id, notifyFromMuted(!mutedFromNotify(c.notify))))} onDelete={() => (animateNextLayout(), people.deleteChat(c.account_id))} />
                ))}
              </View>
            ) : null}
          </>
        )}
      </>
    );
  }

  const listPage = (
    <View style={{ flex: 1, backgroundColor: t.grouped }}>
      <ScrollView
        contentInsetAdjustmentBehavior="never"
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={[styles.wrap, { paddingTop: insets.top + 8 }]}
        // pull down: fetch everything again (a new device that did not get its contacts relies on this to retry)
        // pulling down a little past the top (not yet enough to refetch) reveals the search box; an Android list cannot be pulled past the top, so it is revealed together when the pull reaches refetch
        onScrollEndDrag={(e) => e.nativeEvent.contentOffset.y < -24 && reveal()}
        refreshControl={<RefreshControl refreshing={pulling} progressViewOffset={insets.top} onRefresh={() => (reveal(), setPulling(true), void people.retryJoin().then(refreshPeople).finally(() => setPulling(false)))} />}
      >
        {head}
        {body}
      </ScrollView>
      <UsageDock top={insets.top} rows={0}><View /></UsageDock>
    </View>
  );

  if (!wide || !pickable)
    return (
      <View style={{ flex: 1, backgroundColor: t.grouped }}>
        <Readable>{listPage}</Readable>
        <AddContactHost />
      </View>
    );
  return (
    <View style={{ flex: 1, flexDirection: 'row', backgroundColor: t.grouped, paddingLeft: insets.left, paddingRight: insets.right }}>
      <View style={{ width: LEFT_COLUMN, borderRightWidth: StyleSheet.hairlineWidth, borderRightColor: t.separator }}>{listPage}</View>
      {/* the chat is only shown while this page is open: when switched to another tab it does not count as 'chat with them is open', and their messages add to the unread count as usual */}
      <View style={{ flex: 1 }}>{shown && focused ? <ContactChatScreen key={shown} route={{ params: { id: shown } }} navigation={paneNav(navigation, setSel)} /> : <WideEmpty />}</View>
      <AddContactHost />
    </View>
  );
}

/** Two columns with nobody opened yet: one grey line in the centre of the right column (same as WideEmpty on the home page) */
function WideEmpty() {
  const t = useTheme();
  const { t: tr } = useTranslation();
  return (
    <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', padding: space.gutter }}>
      <Text style={{ fontSize: font.sub, color: t.textFaint, textAlign: 'center' }}>{tr('contacts.wideEmpty')}</Text>
    </View>
  );
}

/**
 * Clone not on yet: a dark green card on top, the whole card cannot be tapped (it cannot be turned on from the phone), it can be closed at top right and then does not come back.
 * No avatar, and the text only says 'Please turn it on on your computer'; it must not be as understated as the old white one.
 * Dark green is the icon's background colour, and the green bean in the icon is the clone; same colour in dark mode.
 */
const CLONE_GREEN = '#0E7A43';
function WakeCard() {
  const { t: tr } = useTranslation();
  return (
    <View style={styles.wake}>
      <View style={{ flex: 1, gap: 2 }} accessible accessibilityLabel={`${tr('contacts.wakeTitle')}，${tr('contacts.wakeBody')}`}>
        <Text style={{ color: '#FFFFFF', fontSize: 19, lineHeight: 25, fontWeight: '600' }}>{noOrphan(tr('contacts.wakeTitle'))}</Text>
        <Text style={{ color: 'rgba(255,255,255,0.86)', fontSize: 16, lineHeight: 22 }}>{noOrphan(tr('contacts.wakeBody'))}</Text>
      </View>
      <Pressable accessibilityRole="button" accessibilityLabel={tr('common.close')} hitSlop={16} onPress={() => (animateNextLayout(), clone.wakeOff())} style={({ pressed }) => [styles.wakeClose, { opacity: pressed ? 0.5 : 1 }]}>
        <Sym name="xmark" else="closeSmall" size={13} weight="semibold" color="rgba(255,255,255,0.7)" />
      </Pressable>
    </View>
  );
}

/** 'New friends' left of '+': only shown when someone requests to add me, the red number at top right is how many people; tapping goes to a separate page */
function NewFriends({ n, onPress }: { n: number; onPress: () => void }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const label = tr('newFriends.title');
  return (
    <View>
      <Drop height={40} label={label} say={`${label}，${n}`} onPress={onPress} />
      <View pointerEvents="none" style={[styles.badge, styles.corner, { backgroundColor: t.red }]}>
        <Text style={{ color: '#FFFFFF', fontSize: 13, fontWeight: '700', fontVariant: ['tabular-nums'] }}>{n > 99 ? '99+' : n}</Text>
      </View>
    </View>
  );
}

/** One row: round avatar, name, time at top right, the latest message on the second line, unread count on the right */
/** Swipe left: 'Pin' and a red 'Delete' (tap once more on 'Confirm delete') */
function ContactLine({ c, extra, now, last, selected, onPress, onMenu, onDelete }: { c: ContactView; /** cards from my clone that are not on the home page, counted with the unread ones */ extra: number; now: number; last: boolean; selected?: boolean; onPress: () => void; onMenu: (id: string) => void; onDelete: () => void }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const name = nameOf(c);
  const line = lastLineText(c, tr);
  const gone = c.reach === 'unreachable' || !!c.web?.gone;
  const unread = Math.max(0, c.unread ?? 0) + extra;
  const menu = [
    // pin (the same thing as the switch on the chat info page)
    { id: 'pin', title: tr(c.pinned ? 'contacts.unpin' : 'contacts.pin'), symbol: c.pinned ? 'pin.slash' : 'pin', feel: 'done' as const },
    // a person from the web does not have this: when the clone is online, their messages are not loud anyway
    ...(c.web ? [] : [{ id: 'mute', title: tr(mutedFromNotify(c.notify) ? 'contacts.unmute' : 'contacts.mute'), symbol: mutedFromNotify(c.notify) ? 'bell' : 'bell.slash', feel: 'done' as const }]),
    { id: 'profile', title: tr('contacts.seeProfile'), symbol: 'person.crop.circle' },
  ];
  return (
    <>
      <SwipeRow flat danger label={tr('contacts.deleteChat')} sure={tr('contacts.deleteChatSure')} onAction={onDelete} more={{ label: tr(c.pinned ? 'contacts.unpin' : 'contacts.pin'), symbol: c.pinned ? 'pin.slash' : 'pin', icon: 'chevronUp', onAction: () => onMenu('pin') }}>
        <Pressable accessibilityRole="button" accessibilityLabel={[name, line.text, unread ? String(unread) : ''].filter(Boolean).join('，')} accessibilityState={selected ? { selected: true } : undefined} onPress={onPress} onLongPress={() => {}} delayLongPress={400} style={({ pressed }) => [styles.line, pressed || selected ? { backgroundColor: t.secondary } : null]}>
        <RowMenu items={menu} corner={0} onPick={onMenu} />
        <View pointerEvents="none">
          <Avatar name={c.name || c.publicName} email={c.email} photo={c.avatar} uri={c.publicAvatarUrl} size={48} dim={gone} />
        </View>
        <View pointerEvents="none" style={{ flex: 1, minWidth: 0, gap: 2 }}>
          <View style={{ flexDirection: 'row', alignItems: 'baseline', gap: 8 }}>
            <Text numberOfLines={1} style={{ flex: 1, color: t.text, fontSize: 17, lineHeight: 22, fontWeight: '600' }}>{name}</Text>
            {c.pinned ? <Sym name="pin.fill" else="chevronUp" size={11} color={t.textFaint} /> : null}
            <Text style={{ color: t.textSub, fontSize: 14, fontVariant: ['tabular-nums'] }}>{listTime(c.lastAt ?? c.since_ms, now, tr)}</Text>
          </View>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 20 }}>
            <Text numberOfLines={1} style={{ flex: 1, fontSize: 15, lineHeight: 20, color: line.tone === 'decide' ? t.accentText : line.tone === 'gone' ? t.textFaint : t.textSub, fontWeight: line.tone === 'decide' ? '700' : '400' }}>{line.text}</Text>
            {unread ? (
              <View style={[styles.badge, { backgroundColor: t.red }]}>
                <Text style={{ color: '#FFFFFF', fontSize: 13, fontWeight: '700', fontVariant: ['tabular-nums'] }}>{unread > 99 ? '99+' : unread}</Text>
              </View>
            ) : null}
          </View>
        </View>
        </Pressable>
      </SwipeRow>
      {last ? null : <View style={[styles.sep, { backgroundColor: t.separator }]} />}
    </>
  );
}

function Search({ q, setQ }: { q: string; setQ: (v: string) => void }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  return (
    <View style={[styles.search, { backgroundColor: t.card }]}>
      <Sym name="magnifyingglass" else="search" size={16} color={t.textSub} />
      <TextInput value={q} onChangeText={setQ} placeholder={tr('contacts.search')} placeholderTextColor={t.textSub} accessibilityLabel={tr('contacts.search')} returnKeyType="search" autoCorrect={false} autoCapitalize="none" style={{ flex: 1, color: t.text, fontSize: 17, paddingVertical: 0 }} />
      {q ? (
        <Pressable accessibilityRole="button" accessibilityLabel={tr('common.close')} onPress={() => setQ('')} hitSlop={14}>
          <Sym name="xmark.circle.fill" else="closeSmall" size={17} color={t.textFaint} />
        </Pressable>
      ) : null}
    </View>
  );
}

/** Nobody yet: one 'Add contact' button, then my QR code card (tap for the full-screen code). No explanatory text */
function EmptyContacts({ onAdd, onMyCode }: { onAdd: () => void; onMyCode: () => void }) {
  const { t: tr } = useTranslation();
  return (
    <>
      {/* a bit more space above and below between the cards, so it does not crowd the two cards */}
      <PillButton kind="primary" label={tr('contacts.add')} onPress={onAdd} style={{ marginVertical: 14 }} />
      <MyCodeCard side={248} onPress={onMyCode} />
    </>
  );
}

const styles = StyleSheet.create({
  wrap: { paddingBottom: 110, gap: 12, paddingHorizontal: 16 },
  // when '+' is not shown (server too old) the button's height is still reserved, so the title does not jump up
  titleRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingLeft: 18, gap: 8, marginTop: 6, marginBottom: 2, minHeight: 40 },
  tools: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  corner: { position: 'absolute', top: -6, right: -6 },
  wake: { flexDirection: 'row', alignItems: 'center', gap: 14, paddingVertical: 18, paddingHorizontal: 18, borderRadius: radius.card, borderCurve: 'continuous', backgroundColor: CLONE_GREEN },
  wakeClose: { alignSelf: 'flex-start', paddingTop: 4 },
  line: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingLeft: 16, paddingRight: 16, paddingVertical: 11, minHeight: 70 },
  sep: { height: StyleSheet.hairlineWidth, marginLeft: 76 },
  badge: { minWidth: 22, height: 22, borderRadius: 11, paddingHorizontal: 6, alignItems: 'center', justifyContent: 'center' },
  search: { height: 44, borderRadius: 22, paddingLeft: 12, paddingRight: 10, flexDirection: 'row', alignItems: 'center', gap: 6 },
});
