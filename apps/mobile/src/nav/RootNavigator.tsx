// The root navigation has three sets depending on state:
// - Not signed in: only the sign-in page (AP1).
// - Signed in but not yet at the home page: only the onboarding set (AP2 onboarding, APN2 go to the computer and tap Allow, APN5 5 phones reached, APM6 this phone was removed), without the 4 bottom tabs.
//   With a usable computer and others still waiting for approval: stays on APN2, and "Use the ones that work" goes in.
// - Connected: four bottom tabs (Home, Contacts, Tasks, Me; Home used to be called Pane; the second slot was switched from "Today" to "Contacts" on 2026-12-10, and the Today page is reached only from Home), other pages are pushed onto the stack.
// - Just signed in and no name set yet: before the onboarding and the home page, one screen "What is your name?".
// When the state changes the whole set is swapped, and pages do not jump by themselves (it used to be 4 tabs in every state, with sign-in only a popup).
// Tabs: iOS uses the system native tab bar (at the bottom on iPhone, a floating top tab bar on iPad that can switch the sidebar);
// Android still uses the JS bottom tabs for now (the native set on Android needs separate icon resources, to be swapped in the Android batch).
import { DemoScreen } from '../screens/pairing/DemoScreen';
import React from 'react';
import { ActivityIndicator, AppState, Platform, Pressable, Text, View } from 'react-native';
import { NavigationContainer, DefaultTheme, DarkTheme, createNavigationContainerRef } from '@react-navigation/native';
import { createBottomTabNavigator } from '@react-navigation/bottom-tabs';
import { createNativeBottomTabNavigator } from '@react-navigation/bottom-tabs/unstable';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import { useWindowDimensions } from 'react-native';
import { useTranslation } from 'react-i18next';
import { useScheme, useTheme } from '../theme/ThemeProvider';
import { PaneScreen } from '../screens/pane/PaneScreen';
import { TodayScreen } from '../screens/today/TodayScreen';
import { TasksScreen } from '../screens/tasks/TasksScreen';
import { TaskDetailScreen } from '../screens/task/TaskDetailScreen';
import { SuggestionScreen } from '../screens/today/SuggestionScreen';
import { RecapListScreen, RecapTaskScreen } from '../screens/today/RecapBlock';
import { NewTaskScreen } from '../screens/newtask/NewTaskScreen';
import { MeScreen } from '../screens/me/MeScreen';
import { IdAskSheet } from '../screens/contacts/IdAskSheet';
import { ContactsScreen } from '../screens/contacts/ContactsScreen';
import { ContactProfileScreen } from '../screens/contacts/ContactProfileScreen';
import { ContactChatScreen } from '../screens/contacts/ContactChatScreen';
import { ChatInfoScreen } from '../screens/contacts/ChatInfoScreen';
import { ChatSearchScreen } from '../screens/contacts/ChatSearchScreen';
import { AskAnswerScreen } from '../screens/ask/AskAnswerScreen';
import { CloneAnswersScreen } from '../screens/contacts/CloneAnswersScreen';
import { AskDetailScreen } from '../screens/ask/AskDetailScreen';
import { AskFullScreen } from '../screens/ask/AskFullScreen';
import { AskLogScreen } from '../screens/ask/AskLogScreen';
import { AskWindowScreen } from '../screens/ask/AskWindowScreen';
import { DraftScreen } from '../screens/ask/DraftScreen';
import { AskWriteScreen } from '../screens/ask/AskWriteScreen';
import { AskStartScreen } from '../screens/ask/AskStartScreen';
import { EditSayScreen } from '../screens/ask/EditSayScreen';
import { EntrustScreen } from '../screens/ask/EntrustScreen';
import { registerAskNav } from '../screens/ask/nav.ts';
// M3b: an item someone handed to me (the take-over page), ignored and finished items on the profile page; the box at the top of the conversation and where tapping goes are in incomingWire.ts
import { IncomingScreen } from '../screens/ask/incomingScreen';
import { IgnoredScreen } from '../screens/ask/ignoredScreen';
import { registerIncoming } from '../screens/ask/incomingWire';
registerIncoming();
// M3c: the review section, bottom buttons, and opening one item into the item page (coexists with Taker above, they do not cover each other)
import { registerReview } from '../screens/ask/reviewWire';
registerReview();
import { DecideScreen, ReviewScreen } from '../screens/ask/ReviewScreen';
import { focusOfPush, peerOfPush } from '../people/cloneApp.ts';
import { useCloneNoticeTotal } from '../screens/contacts/cloneNotices.ts';
import { openAskTarget } from '../screens/home/askNav.ts';
import { AskCounter } from '../screens/home/useHomeAsks.ts';
import { openContact } from '../screens/contacts/nav';
import { addFlow } from '../screens/contacts/AddContactSheet';
import { parseScanned } from '../people/qr.ts';
import { ScanContactScreen } from '../screens/contacts/ScanContactScreen';
import { AddContactScreen } from '../screens/contacts/AddContactScreen';
import { NewFriendsScreen } from '../screens/contacts/NewFriendsScreen';
import { MyCodeScreen } from '../screens/contacts/MyCodeScreen';
import { BlockedScreen } from '../screens/contacts/BlockedScreen';
import { DeviceJoinScreen } from '../screens/contacts/DeviceJoin';
import { ProfileSetupScreen } from '../screens/contacts/ProfileSetupScreen';
import { PickIdScreen } from '../screens/contacts/PickIdScreen';
import { RecoveryCodeScreen } from '../screens/me/RecoveryCodeScreen';
import { RecoverWordsScreen } from '../screens/me/RecoverWordsScreen';
import { RecoverMailScreen } from '../screens/me/RecoverMailScreen';
import { MoveEmailScreen, MoveProgressScreen, MoveWhatScreen, MoveWhyScreen } from '../screens/me/MoveScreens';
import { initMove, useMove, usePcNamesForMove } from '../people/moveFlow.ts';
import { devShot } from '../screens/pairing/devShot';
import { Avatar } from '../ui/Avatar';
import { endFresh, needsId, needsProfile, startPeople, usePeople, usePeopleBadge } from '../people/store.ts';
import { waitingCount } from '../screens/pane/model.ts';
import { ReleaseScreen } from '../screens/pane/ReleaseScreen';
import { DiffScreen } from '../screens/task/DiffScreen';
import { BackgroundScreen } from '../screens/task/BackgroundScreen';
import { HiddenTasksScreen, RepeatTasksScreen, ProjectScreen, ProjectsScreen, SplitTasksScreen, StuckScreen } from '../screens/tasks/ListScreens';
import { DailySourceScreen, RevisitScreen } from '../screens/today/MoreScreens';
import { AutoScreen, DisplayScreen, LanguageScreen, LogScreen, SettingsScreen } from '../screens/me/SubScreens';
import { AboutScreen, ErrorsScreen, LicensesScreen } from '../screens/me/AboutScreen';
import { LoginScreen } from '../screens/pairing/LoginScreen';
import { DisabledScreen } from '../screens/pairing/DisabledScreen';
import { RulesScreen } from '../screens/tasks/RulesScreen';
import { rootStage } from '../services/disabled.ts';
import { useForceUpdate } from '../update/useForceUpdate';
import { ForceUpdateScreen } from '../update/ForceUpdateScreen';
import { ComputersScreen } from '../screens/pairing/ComputersScreen';
import { ConnectComputerScreen } from '../screens/pairing/ConnectComputerScreen';
import { ScanCodeScreen } from '../screens/pairing/ScanCodeScreen';
import { AccountScreen } from '../screens/me/AccountScreen';
import { UsagePcScreen, UsageScreen } from '../screens/me/UsageScreen';
import { UsageHowScreen, UsageMonthScreen, UsageTaskScreen, UsageTasksScreen } from '../screens/me/UsageMore';
import { UsageContactsPeerScreen, UsageContactsScreen } from '../screens/me/UsageContacts';
import { DeleteAccountScreen } from '../screens/me/DeleteAccountScreen';
import { ChangePasswordScreen } from '../screens/me/ChangePasswordScreen';
import { EmailSetupScreen } from '../screens/pairing/EmailSetupScreen';
import { PrivacyOpenSourceScreen } from '../screens/pairing/PrivacyOpenSourceScreen';
import { DeviceScreen } from '../screens/pairing/DeviceScreen';
import { ScanResultSheet } from '../screens/pairing/ScanResultSheet';
import { JoinedSheet, LoginNoticeSheet } from '../screens/pairing/PairingSheets';
import { useSession } from '../services/session';
import { clearJustConnected, usePairing, usePairingPolling } from '../pairing/store.ts';
import { SvgXml } from 'react-native-svg';
import { tabIcons } from '../ui/tabIcons';
import { Readable, useWide } from '../ui/layout.ts';
import { WindowControlsInset } from '../ui/WindowControlsInset';
import { useLinger } from '../ui/Sheet';
import { SafeAreaProvider, useSafeAreaInsets } from 'react-native-safe-area-context';
import { sync, syncSnapshot, useSyncPick, whenFirstScreen } from '../sync/store.ts';
import { isStuck } from '../screens/tasks/model.ts';
import { listenLaUrls } from '../liveactivity/liveActivity.ts';
import type { LaTarget } from '../liveactivity/url.ts';
import { onPushTarget, takePushTarget } from '../push/push.ts';
import { launchReady, listenAppUrls } from '../links/appLinks.ts';
import { pairCodeFromLink } from '../pairing/payload.ts';
import { keepWhere, takeBackTo } from './keep.ts';
import { keepOf, leftFor, stays, type Moved } from './where.ts';

// Where tapping a row of the box at the top of the conversation and "+ > Hand over an item" goes (screens/ask/nav.ts)
registerAskNav();

// Tapping the Dynamic Island, lock screen card, or Android ongoing notification opens the app: the blank area stays on the page it was on, "Open" goes to that item's task detail (to the home page when locked).
// Going to the Home, Contacts and Tasks tabs always carries pop: pop back to the bottom layer. Without it React Navigation 7 stacks a new home page above the conversation, one layer per tap.
// Before the 4-tab set is entered (not signed in, onboarding) it is stored first and used once inside.
const navRef = createNavigationContainerRef<any>();
let laTarget: LaTarget | null = null;
/** The system camera scanned a code on the computer and opened the app (https://openpeas.com/pair#..., older computers use couchship.com): handed to the scan page set once navigation is ready */
let pairCode: string | null = null;
/** An opened ID link or in-person code (unified ID): it is known whose it is, and once at the home page it asks "Add {name} as a contact?" */
let contactLink: { name: string; code?: { code: string; fpr: string | null; person: string } } | null = null;
/** The system camera scanned someone's 'my code' where the name cannot be seen in the code (the old couchship://c/...): once in the 4-tab set it asks whether to add them */
let addCode: { code: string; fpr: string | null; person?: string } | null = null;

// The system text size changed while the app was open, and RN changes only the font size without re-laying out (measured on the simulator: text gets bigger, line height does not, and it gets cut off).
// When the font scale changes the whole tree is redrawn; the navigation position is saved first and restored, so the user stays on the page they were on.
// Each set stores its own (not signed in, onboarding, 4 tabs), so that switching sets does not pick the wrong one.
const savedNavState: Record<string, any> = {};
/** After a page error, tapping "Reopen": forget which page it was on and start from the home page (otherwise it returns to the page that errored). */
export function forgetNavState() {
  keepWhere(null);
  for (const k of Object.keys(savedNavState)) delete savedNavState[k];
}

// What caused the last page change: tapping back, swiping from the edge, tapping a lock screen card, tapping a notification... when leaving an inner page to the tab level, tell the computer to log a line (where.ts leftFor)
let moved: Moved = null;
let noted = false;
const movedBy = (why: string) => void (moved = { why, at: Date.now() });

const Tabs = createBottomTabNavigator();
const NativeTabs = createNativeBottomTabNavigator();
// One-column pages are limited to a width of 640 and centered on wide screens (iPad, landscape); Pane, Tasks and Contacts split into two columns themselves and are not wrapped
const readable = ({ children }: { children: React.ReactNode }) => <Readable>{children}</Readable>;
const fullWidth = ({ children }: { children: React.ReactNode }) => <>{children}</>;
// The native tab bar floats above the content (at the top on iPad, at the bottom on iPhone), and the system counts it into each tab page's own safe area;
// each tab page is wrapped in a SafeAreaProvider so the insets the page reads include the tab bar and the content is not covered.
// In a narrow window the tab bar is at the bottom, and the top must also leave room for the red-yellow-green buttons at the top left of iPad windowed mode (WindowControlsInset narrowOnly).
const tabFull = ({ children }: { children: React.ReactNode }) => (
  <SafeAreaProvider>
    <WindowControlsInset narrowOnly>{children}</WindowControlsInset>
  </SafeAreaProvider>
);
const tabReadable = ({ children }: { children: React.ReactNode }) => (
  <SafeAreaProvider>
    <WindowControlsInset narrowOnly>
      <Readable>{children}</Readable>
    </WindowControlsInset>
  </SafeAreaProvider>
);
const Stack = createNativeStackNavigator();

/**
 * How long the launch screen waits at most for the last content. When the small first-screen piece exists there is no need to wait: it is read in tens of milliseconds,
 * much earlier than the shortest 1.6 seconds of the launch animation. This limit only applies when there is no such piece (the first open right after upgrading, with only the whole thing, which takes a second or two or more):
 * better to let the launch screen stay a bit longer than to show a page with no content first. Set to 2.5 seconds: longer is useless, since the iPhone launch screen closes by itself 3 seconds after the program starts (LaunchView.swift).
 */
const FIRST_WAIT_MS = 2500;
/** How long to wait at most for the locally stored "which computer is connected" (the keychain is read four or five times, usually tens of milliseconds); if it cannot be read the app must still not stay undrawn forever */
const LOCAL_WAIT_MS = 1500;
/** How long to wait at most after sign-in for the server to say "whether a name has been set"; if no answer this time it does not block (it is filled in when entering contacts) */
const PROFILE_WAIT_MS = 2500;

// Tab icons: filled version when selected, line version when not, with the color following the tab color.
function tabIcon(name: keyof typeof tabIcons) {
  return ({ color, focused }: { color: string; focused: boolean }) => {
    const svg = focused ? tabIcons[name].selected : tabIcons[name].normal;
    return <SvgXml xml={svg.replace(/currentColor/g, color)} width={28} height={28} />;
  };
}

// Three badges: Home "needs you" count (waiting on a decision in a window + items from contacts); for Contacts, if unseen, add requests to add me (people/model.ts contactsBadge, people with notifications off count too); a dot on Tasks when something is stuck.
// Subscribe only to these three badges: if the counts and dots did not change, the whole tab bar is not redrawn (it used to redraw every second whenever any task had activity).
// It used to put a dot on "Today" in the tab bar when Today had a new batch of suggestions; now that Today does not occupy the tab bar there is no such dot (the "Today's suggestions" at the bottom of Home is still shown as usual).
function useTabBadges() {
  const { cards, stuck } = useSyncPick((v) => {
    const now = Date.now();
    const l = v.ledger;
    return {
      cards: l ? waitingCount(l.tasks, l.cards) : 0,
      stuck: !!l && l.tasks.some((x) => !x.hidden && !x.archived && isStuck(x, l.cards, now)),
      minute: Math.floor(now / 60_000), // whether something is stuck is judged per minute
    };
  });
  // Intros and unanswered questions from my clone's chats are not on the home page; they add to the Contacts badge
  const people = usePeopleBadge() + useCloneNoticeTotal();
  const [asks, setAsks] = React.useState(0);
  return { cards: cards + asks, people, stuck, counter: <AskCounter onCount={setAsks} /> };
}

// iOS native tab bar: icons are vector images in Xcode assets (generated by scripts/gen_mobile_tab_icons.py); font size, spacing and position are left to the system; icon 28, text per the system default.
// Differences from the Android set: the tab font size is decided by the system (about 10 on iPhone, larger for iPad top tabs); selected text and icon are the same color;
// the Home count badge uses the system default white text on red (the iOS badge text is always white; it used to be black on yellow). The dots on Today and Tasks also use the system red:
// on iOS the badges of the whole tab bar share one color that follows the selected tab; if Today was set to orange, the "3" on Home also turned orange when switched to Today (seen on a real-device simulator on 2026-12-04).
function NativeTabsScreen({ avatar }: { avatar: boolean }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const { cards, people, stuck, counter } = useTabBadges();
  const icon = (name: string) => ({ focused }: { focused: boolean }) =>
    focused ? { type: 'image' as const, source: { uri: `tab_${name}_selected` }, tinted: false } : { type: 'image' as const, source: { uri: `tab_${name}` } };
  return (
    <>
    {counter}
    <NativeTabs.Navigator
      screenOptions={{
        headerShown: false,
        tabBarActiveTintColor: t.tabLabelOn,
        tabBarInactiveTintColor: t.textSub,
        // Like the Fitness app on iPad: only top tabs, with no button for switching the sidebar
        tabBarControllerMode: 'tabBar',
        // The page leaves its own margins by the safe area (insets measured by tabFull / tabReadable); do not let the system add another one to the first scroll area, otherwise the top of "Me" gets twice the space
        overrideScrollViewContentInsetAdjustmentBehavior: false,
      }}
      screenLayout={tabFull}
    >
      <NativeTabs.Screen name="Pane" component={PaneScreen} options={{ title: tr('tab.pane'), tabBarIcon: icon('pane'), tabBarBadge: cards > 0 ? cards : undefined }} />
      <NativeTabs.Screen name="Contacts" component={ContactsScreen} options={{ title: tr('tab.contacts'), tabBarIcon: icon('contacts'), tabBarBadge: people > 0 ? people : undefined }} />
      <NativeTabs.Screen name="Tasks" component={TasksScreen} options={{ title: tr('tab.tasks'), tabBarIcon: icon('tasks'), tabBarBadge: stuck ? '' : undefined }} />
      {/* iPad wide screen: "Me" does not take a tab and goes to the avatar at the top right (like the Fitness app); iPhone and narrow iPad windows (tab bar at the bottom) still have it as the fourth tab */}
      {avatar ? null : <NativeTabs.Screen name="Me" component={MeScreen} layout={tabReadable} options={{ title: tr('tab.me'), tabBarIcon: icon('me') }} />}
      {/* "New task" is no longer in the tab bar (put in the last slot of the tab bar on 2026-12-04, moved back to the top on 2026-12-07: top right of Home, Today, Tasks and Me has a "+ New task") */}
    </NativeTabs.Navigator>
    </>
  );
}

const IS_PAD = Platform.OS === 'ios' && Platform.isPad;

// The round avatar button at the top right of iPad: the same height as the top tab bar, tapping it pushes "Me". Since 2026-12-10 it is the person's own photo (those without one use the first letter of the name)
function MeAvatarButton({ navigation }: { navigation: any }) {
  const { t: tr } = useTranslation();
  const insets = useSafeAreaInsets();
  const { account } = useSession();
  const me = usePeople((p) => p.data.me);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={tr('tab.me')}
      onPress={() => navigation.navigate('MeRoot')}
      hitSlop={6}
      style={({ pressed }) => ({
        position: 'absolute',
        // Aligned vertically with the top tab bar (the Fitness app avatar is also on the same line as the tab bar)
        top: insets.top,
        right: Math.max(insets.right, 0) + 12,
        opacity: pressed ? 0.7 : 1,
      })}
    >
      <Avatar name={me?.name} email={account?.email ?? 'OpenPeas'} photo={me?.avatar} size={44} />
    </Pressable>
  );
}

function IosTabsScreen({ navigation }: { navigation: any }) {
  const wide = useWide();
  const avatar = IS_PAD && wide;
  return (
    <View style={{ flex: 1 }}>
      <NativeTabsScreen avatar={avatar} />
      {avatar ? <MeAvatarButton navigation={navigation} /> : null}
    </View>
  );
}

const TabsScreen = Platform.OS === 'ios' ? IosTabsScreen : JsTabsScreen;

function JsTabsScreen() {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const { cards, people, stuck, counter } = useTabBadges();
  const ring = { borderWidth: 2, borderColor: t.tabBar };
  const dot = { minWidth: 12, maxHeight: 12, borderRadius: 6, fontSize: 1, lineHeight: 12, ...ring };
  return (
    <>
    {counter}
    <Tabs.Navigator
      screenOptions={{
        headerShown: false,
        tabBarActiveTintColor: t.accent,
        tabBarInactiveTintColor: t.textSub,
        tabBarStyle: { backgroundColor: t.tabBar, borderTopColor: t.separator },
        // Tab text size 11; the selected text is bold in #B4530C, one shade darker than the icon
        tabBarLabel: ({ focused, children }: { focused: boolean; children: string }) => (
          <Text style={{ fontSize: 11, fontWeight: focused ? '700' : '500', color: focused ? t.tabLabelOn : t.textSub }}>{children}</Text>
        ),
      }}
    >
      <Tabs.Screen
        name="Pane"
        component={PaneScreen}
        options={{ title: tr('tab.pane'), tabBarIcon: tabIcon('pane'), tabBarBadge: cards > 0 ? cards : undefined, tabBarBadgeStyle: { backgroundColor: '#FEBC2E', color: '#1C1C1E', fontWeight: '700', ...ring } }}
      />
      <Tabs.Screen
        name="Contacts"
        component={ContactsScreen}
        layout={fullWidth}
        options={{ title: tr('tab.contacts'), tabBarIcon: tabIcon('contacts'), tabBarBadge: people > 0 ? people : undefined, tabBarBadgeStyle: { backgroundColor: '#FEBC2E', color: '#1C1C1E', fontWeight: '700', ...ring } }}
      />
      <Tabs.Screen
        name="Tasks"
        component={TasksScreen}
        options={{ title: tr('tab.tasks'), tabBarIcon: tabIcon('tasks'), tabBarBadge: stuck ? '' : undefined, tabBarBadgeStyle: { backgroundColor: t.red, ...dot } }}
      />
      <Tabs.Screen name="Me" component={MeScreen} layout={readable} options={{ title: tr('tab.me'), tabBarIcon: tabIcon('me') }} />
    </Tabs.Navigator>
    </>
  );
}

export function RootNavigator() {
  const t = useTheme();
  const scheme = useScheme();
  const { t: tr } = useTranslation();
  const navTheme = scheme === 'dark' ? DarkTheme : DefaultTheme;
  const { fontScale } = useWindowDimensions();
  const { ready, account, disabled } = useSession();
  const { phone, links, entered, access, justConnected, justJoined, localReady } = usePairing();
  const connecting = useLinger(!!justConnected);
  const joining = useLinger(!!justJoined);
  const fu = useForceUpdate();
  // Login state read, account changed: read this phone's contacts, pull from the server (people/store.ts)
  React.useEffect(() => {
    if (account?.id) void startPeople({ id: account.id, email: account.email ?? null, method: account.method });
  }, [account?.id, account?.email, account?.method]);
  const ps = usePeople();
  // Moving: after sign-in continue a half-finished move, and start counting how long the server has been unreachable
  React.useEffect(() => {
    if (account?.id) initMove({ devDownHours: devShot()?.moveDownSince });
  }, [account?.id]);
  const mv = useMove();
  usePcNamesForMove();
  // After moving, tapping "Go scan": once in the 4-tab set, open "Add a computer"
  const [scanAfterMove, setScanAfterMove] = React.useState(false);
  // Just signed in: wait up to 2.5 seconds to see whether the server has my name; if no answer (no network, too slow) it does not block this time, and is filled in on first entering contacts
  const [freshWait, setFreshWait] = React.useState(false);
  React.useEffect(() => {
    if (!ps.fresh) return;
    setFreshWait(true);
    const timer = setTimeout(() => setFreshWait(false), PROFILE_WAIT_MS);
    return () => clearTimeout(timer);
  }, [ps.fresh]);
  const profileKnown = ps.server === 'old' || ps.offline || (ps.server === 'ok' && ps.loaded && ps.ownOnServer !== 'unknown');
  React.useEffect(() => {
    if (ps.fresh && !freshWait && !profileKnown) endFresh();
  }, [ps.fresh, freshWait, profileKnown]);
  // Version too old has top priority, then account disabled (APB1): the whole screen is only that page, with no bottom tabs shown
  const stage = rootStage({
    outdated: fu.outdated,
    account: !!account,
    disabled: !!disabled,
    // Enter the 4 tabs even with no computer connected (people without a computer must also be able to chat with people, and the home page guides connecting a computer).
    // Those that stay in the onboarding set: first sign-in where it is not yet checked whether the account has computers, the account has computers but this phone still has to go to the computer and tap Allow (APN2), 5 reached, removed.
    // entered is also recorded when the account is found to have no computer at all (pairing/store.ts applyAccess), and next time it opens straight in
    setupDone: entered && phone.kind !== 'limit' && phone.kind !== 'removed' && !(links.length === 0 && !!access && access.length > 0),
  });
  const signedIn = stage === 'setup' || stage === 'main';
  // Create an ID: comes right after "What is your name", and is also filled in when an old user opens the app after upgrading; it must be created
  const profileStage = signedIn && (needsProfile(ps, 'login') ? 'ask' : ps.fresh && freshWait && !profileKnown ? 'wait' : needsId(ps) ? 'id' : null);
  // In the onboarding set every computer is checked every 5 seconds (waiting for Allow on the computer), in the 4-tab set once a minute; when disabled nothing is checked
  usePairingPolling(stage === 'main' ? 'main' : stage === 'disabled' || stage === 'update' ? 'off' : 'setup');
  const [laTick, setLaTick] = React.useState(0);
  React.useEffect(() => listenLaUrls((r) => {
    laTarget = r;
    setLaTick((n) => n + 1);
  }), []);
  const goLa = React.useCallback(() => {
    if (stage !== 'main' || !laTarget || !navRef.isReady()) return;
    const r = laTarget;
    laTarget = null;
    if (stays(r)) return;
    movedBy('card');
    // jump: scroll Home to the most recent item (coming in from a notification must stay on the item waiting for you)
    if (r.to === 'pane') navRef.navigate('Root', { screen: 'Pane', params: { jump: Date.now() } }, { pop: true });
    else if (r.to === 'tasks') navRef.navigate('Root', { screen: 'Tasks' }, { pop: true });
    else navRef.navigate('TaskDetail', { id: r.id, from: tr('tab.pane') });
  }, [stage, tr]);
  React.useEffect(goLa, [goLa, laTick]);
  React.useEffect(() => {
    if (!scanAfterMove || stage !== 'main' || mv.phase.kind !== 'idle' || profileStage || !navRef.isReady()) return;
    setScanAfterMove(false);
    navRef.navigate('ConnectComputer');
  }, [scanAfterMove, stage, mv.phase.kind, profileStage]);
  // Opened from a push (push/logic.ts openTarget): jump only once in the 4-tab set
  const [pushTick, setPushTick] = React.useState(0);
  React.useEffect(() => onPushTarget(() => setPushTick((n) => n + 1)), []);
  React.useEffect(() => {
    if (stage !== 'main' || !navRef.isReady()) return;
    const p = takePushTarget();
    if (!p) return;
    movedBy('push');
    if (p.to === 'task') {
      // The push carries the computer's original id; with several computers the merged ledger prefixes the id with "computer::" (the id carries a device number, so it is not mistaken)
      const t = syncSnapshot().ledger?.tasks.find((x) => x.id === p.id || x.id.endsWith(`::${p.id}`));
      if (t) navRef.navigate('TaskDetail', { id: t.id, from: tr('tab.pane') });
      else navRef.navigate('Root', { screen: 'Tasks' }, { pop: true });
    } else if (p.to === 'tasks') navRef.navigate('Root', { screen: 'Tasks' }, { pop: true });
    else if (p.to === 'contact') openContact(navRef as any, p.id);
    // An item from a contact (M3c): go into that item
    else if (p.to === 'ask') void openAskTarget(navRef as any, p);
    // The clone received a file and quoted a price: go into that conversation; if another page was tapped while waiting, do not jump
    else if (p.to === 'letter') {
      const where = navRef.getCurrentRoute()?.key;
      void peerOfPush(p.seq).then((peer) => navRef.getCurrentRoute()?.key === where && (peer ? openContact(navRef as any, peer, focusOfPush(p.seq)) : navRef.navigate('Root', { screen: 'Contacts' }, { pop: true })));
    } else if (p.to === 'contacts') navRef.navigate('Root', { screen: 'Contacts' }, { pop: true });
    else if (p.to === 'usage') navRef.navigate('Usage');
    else if (p.to === 'today') navRef.navigate('Today');
    else navRef.navigate('Root', { screen: 'Pane', params: { jump: Date.now() } }, { pop: true });
  }, [stage, pushTick, tr]);
  // Scan opens the app: not signed in -> the same set as "use my own server" (change server, connect after sign-in);
  // onboarding -> the onboarding scan; already in use -> "Add a computer". All go the same way as the camera scanning this code.
  const [pairTick, setPairTick] = React.useState(0);
  const [addTick, setAddTick] = React.useState(0);
  React.useEffect(() => listenAppUrls((url) => {
    // Someone else's ID link or in-person code (unified ID): once in the 4-tab set, ask "Add {name} as a contact?"
    // "Add in the app" on the link page opens couchship://u/{name}: recognized the same as https://couchship.com/u/{name}
    if (/^couchship:\/\/u\//i.test(url)) url = `https://couchship.com/u/${url.slice('couchship://u/'.length)}`;
    const who = parseScanned(url);
    // The name in the code: ones with a short ID carry &n=; a code with a web page is openpeas.com/u/{name}#... (the older couchship.com is also recognized)
    const named = who.kind === 'code' ? (/[#&]n=([a-z0-9._-]{6,30})/.exec(url)?.[1] ?? /^https:\/\/(?:www\.)?(?:openpeas|couchship)\.com\/u\/([a-z0-9._-]{6,30})[/#]/i.exec(url)?.[1]?.toLowerCase() ?? '') : '';
    if (who.kind === 'public_name' || (who.kind === 'code' && named && who.person)) {
      const name = who.kind === 'public_name' ? who.name : named;
      contactLink = { name, ...(who.kind === 'code' ? { code: { code: who.code, fpr: who.fpr, person: who.person ?? '' } } : {}) };
      setPairTick((n) => n + 1);
      return;
    }
    if (who.kind === 'code') {
      addCode = { code: who.code, fpr: who.fpr, ...(who.person ? { person: who.person } : {}) };
      setAddTick((n) => n + 1);
      return;
    }
    const code = pairCodeFromLink(url);
    if (!code) return;
    pairCode = code;
    setPairTick((n) => n + 1);
  }), []);
  // The person in the link: ask only once at the home page (those not signed in or without an ID yet finish those screens first)
  React.useEffect(() => {
    if (!contactLink || stage !== 'main' || profileStage || !navRef.isReady()) return;
    const l = contactLink;
    contactLink = null;
    navRef.navigate('Root', { screen: 'Contacts' }, { pop: true });
    // Land on the "Add contact" page (adding people is a separate page since 2026-12-14): the name is filled in and looked up, and once found the question "Add {name} as a contact?" is asked on that page
    setTimeout(() => navRef.navigate('AddContact', { link: l }), 350);
  });
  const goPair = React.useCallback(() => {
    if (!pairCode || !navRef.isReady() || stage === 'update' || stage === 'disabled') return;
    const code = pairCode;
    pairCode = null;
    if (stage === 'auth') navRef.navigate('ServerScan', { mode: 'server', code });
    else if (stage === 'setup') navRef.navigate('SetupScan', { code });
    // Those with no computer connected yet (the four tabs are there all the same) go to the first-connect scan: once connected it shows "Connected" and asks about notifications; those who connected before get "Add a computer"
    else navRef.navigate('ScanCode', links.length ? { mode: 'add', code, from: tr('tab.pane') } : { code, from: tr('tab.pane') });
  }, [stage, tr, links.length]);
  React.useEffect(goPair, [goPair, pairTick]);
  const goAdd = React.useCallback(() => {
    if (stage !== 'main' || !addCode || !navRef.isReady()) return;
    const x = addCode;
    addCode = null;
    movedBy('card');
    navRef.navigate('Root', { screen: 'Contacts' }, { pop: true });
    setTimeout(() => addFlow.ask(x.code, x.fpr, x.person), 450);
  }, [stage]);
  React.useEffect(goAdd, [goAdd, addTick]);
  // What kind of action caused each page change (GO_BACK tapping back, POP swiping from the edge...); jumps caused by tapping a lock screen card or notification are still written as card, push
  React.useEffect(() => navRef.addListener('__unsafe_action__', (e) => {
    if (e.data.noop || (moved && (moved.why === 'card' || moved.why === 'push') && Date.now() - moved.at < 1000)) return;
    movedBy(String(e.data.action.type));
  }), []);
  // The page standing still: record the time again at the moment of leaving the app (half an hour counts from leaving); forget it on sign-out or disable
  React.useEffect(() => {
    if (stage !== 'main') return ready ? keepWhere(null) : undefined;
    const sub = AppState.addEventListener('change', (a) => a === 'background' && keepWhere(keepOf(savedNavState.main, Date.now())));
    return () => sub.remove();
  }, [stage, ready]);
  // Opening the app: for the tens of milliseconds while the login state is read but the locally stored "which computer is connected" is not yet read, do not draw (the launch screen covers it).
  // It used to draw at this point and was taken as "no computer connected yet": it drew the onboarding set first, and the launch screen also counted it as onboarding and did not wait for the last content. Only the first draw is affected, and sign-in and sign-out later are as before
  const drawn = React.useRef(false);
  const [localWaited, setLocalWaited] = React.useState(false);
  React.useEffect(() => {
    const timer = setTimeout(() => setLocalWaited(true), LOCAL_WAIT_MS);
    return () => clearTimeout(timer);
  }, []);
  if (!ready || (!drawn.current && !!account && !localReady && !localWaited)) return null;
  if (!drawn.current && stage === 'main') {
    // Closed by the system in the background and opened again within half an hour: return to the conversation it was on, with the home page underneath
    const b = takeBackTo();
    if (b) savedNavState.main ??= b;
  }
  drawn.current = true;
  return (
    <NavigationContainer
      ref={navRef}
      onReady={() => {
        // Once there is last content in hand (the small first-screen piece, store.ts whenFirstScreen) and this frame is really drawn, then fade out the launch screen: no blank and no content-less page shows in between
        void whenFirstScreen(stage === 'main' ? FIRST_WAIT_MS : 0).then(() => requestAnimationFrame(() => requestAnimationFrame(launchReady)));
        goLa();
        goPair();
        goAdd();
        // The app was reopened (not coming back from the background): record a line about which page it stays on. A redraw after a font size change also gets here; only the first is recorded
        if (stage === 'main' && !noted) {
          noted = true;
          sync.note(`nav.launch.${navRef.getCurrentRoute()?.name ?? ''}`.toLowerCase());
        }
      }}
      key={fontScale}
      initialState={savedNavState[stage]}
      onStateChange={(st) => {
        const left = leftFor(savedNavState[stage], st, moved, Date.now());
        if (left) sync.note(left);
        savedNavState[stage] = st;
        if (stage === 'main') keepWhere(keepOf(st, Date.now()));
      }}
      theme={{ ...navTheme, colors: { ...navTheme.colors, background: t.bg, card: t.bg, text: t.text, border: t.separator } }}>
      {stage === 'update' ? (
        <Stack.Navigator key="update" screenOptions={{ headerShown: false, contentStyle: { backgroundColor: t.bg } }}>
          <Stack.Screen name="ForceUpdate">{() => <ForceUpdateScreen fu={fu} />}</Stack.Screen>
        </Stack.Navigator>
      ) : stage === 'disabled' ? (
        <Stack.Navigator key="disabled" screenOptions={{ headerShown: false, contentStyle: { backgroundColor: t.bg } }}>
          <Stack.Screen name="Disabled" component={DisabledScreen} />
        </Stack.Navigator>
      ) : stage === 'auth' ? (
        <Stack.Navigator screenLayout={readable} key="auth" screenOptions={{ headerShown: false, contentStyle: { backgroundColor: t.authBg } }}>
          <Stack.Screen name="Login" component={LoginScreen} />
          <Stack.Screen name="ServerScan" component={ScanCodeScreen} options={{ contentStyle: { backgroundColor: t.grouped } }} />
          <Stack.Screen name="EmailSetup" component={EmailSetupScreen} />
          {/* Privacy and open source: pushed up from the bottom, with a close X at the top left */}
          {/* These two pages are white cards on a gray background; on iPad the background on both sides must follow them, not the sign-in page */}
          <Stack.Screen name="PrivacyOpenSource" component={PrivacyOpenSourceScreen} options={{ presentation: 'modal', contentStyle: { backgroundColor: t.grouped } }} />
        </Stack.Navigator>
      ) : signedIn && mv.phase.kind !== 'idle' ? (
        // Moving, paused, finished moving: the whole screen (stays here even if the app is closed and reopened)
        <Stack.Navigator key="move" screenOptions={{ headerShown: false, contentStyle: { backgroundColor: t.grouped } }}>
          <Stack.Screen name="MoveProgress">{() => <MoveProgressScreen onScan={() => setScanAfterMove(true)} />}</Stack.Screen>
        </Stack.Navigator>
      ) : signedIn && mv.offer ? (
        // Own server unreachable for 24 hours in a row: this screen comes up first on opening the app, and "Wait a bit" goes in as usual
        <Stack.Navigator key="move-offer" screenOptions={{ headerShown: false, contentStyle: { backgroundColor: t.grouped } }}>
          <Stack.Screen name="MoveWhy">{({ navigation }) => <MoveWhyScreen onGo={() => navigation.navigate('MoveWhat')} />}</Stack.Screen>
          <Stack.Screen name="MoveWhat" component={MoveWhatScreen} />
          <Stack.Screen name="MoveEmail" component={MoveEmailScreen} />
        </Stack.Navigator>
      ) : profileStage ? (
        <Stack.Navigator key="profile" screenOptions={{ headerShown: false, contentStyle: { backgroundColor: t.grouped } }}>
          {profileStage === 'ask' ? (
            <Stack.Screen name="ProfileSetup">{() => <ProfileSetupScreen />}</Stack.Screen>
          ) : profileStage === 'id' ? (
            <>
              <Stack.Screen name="PickId">{() => <PickIdScreen />}</Stack.Screen>
              {/* Had an ID before, the old server is gone: take it back with the email used to claim the ID (a new phone's first sign-in lands on this screen) */}
              <Stack.Screen name="RecoverMail" component={RecoverMailScreen} />
            </>
          ) : (
            // The one or two seconds waiting for the server to answer: only a small spinner (do not show the home page first and then jump away)
            <Stack.Screen name="ProfileWait">{() => <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center' }}><ActivityIndicator color={t.textSub} /></View>}</Stack.Screen>
          )}
        </Stack.Navigator>
      ) : stage === 'setup' ? (
        <Stack.Navigator screenLayout={readable} key="setup" screenOptions={{ headerShown: false, contentStyle: { backgroundColor: t.bg } }}>
          {/* The name differs from the one in the 4-tab set: when switching sets React Navigation reuses the old position by name, and the same name would stay on the onboarding page */}
          <Stack.Screen name="SetupConnect" component={ConnectComputerScreen} />
          <Stack.Screen name="SetupScan" component={ScanCodeScreen} />
          {/* No computer yet: take a tour of the examples first */}
          <Stack.Screen name="Demo" component={DemoScreen} />
        </Stack.Navigator>
      ) : (
        // No page recognizes "swipe right anywhere on the screen to go back" (fullScreenGestureEnabled): otherwise while looking at something one would go back to the home page for no reason. Since iOS 26 the system defaults to going back on a right swipe anywhere on the screen,
        // and react-native-screens leaves it on unless set; when scrolling up and down, selecting text or viewing images, a finger slightly to the right is taken as going back.
        // With it off, swiping back from the left edge of the screen and tapping the back at the top left still work. On 2026-12-09 only the conversation page was turned off; since 2026-12-13 all are
        <Stack.Navigator screenLayout={readable} key="main" screenOptions={{ headerShown: false, fullScreenGestureEnabled: false, contentStyle: { backgroundColor: t.bg } }}>
          <Stack.Screen name="Root" component={TabsScreen} layout={fullWidth} />
          {/* "Me" opened from the iPad top-right avatar (on iPhone "Me" is a tab and does not go through here) */}
          <Stack.Screen name="MeRoot" component={MeScreen} />
          <Stack.Screen name="TaskDetail" component={TaskDetailScreen} />
          {/* The Today page does not take the tab bar since 2026-12-10, and is entered only from Home "Today's suggestions  All >" and by tapping a Today push */}
          <Stack.Screen name="Today" component={TodayScreen} />
          <Stack.Screen name="Suggestion" component={SuggestionScreen} />
          {/* Pages reached from Contacts: the conversation with a person is taken only when the local library can open it (registerContactChat in startCore of people/store.ts, see screens/contacts/nav.ts) */}
          <Stack.Screen name="ContactChat" component={ContactChatScreen} />
          {/* An item (hand over, glance then send, open, reply, full brief, all exchanges): who goes to which page is in screens/ask/nav.ts */}
          <Stack.Screen name="Entrust" component={EntrustScreen} options={{ presentation: 'modal' }} />
          <Stack.Screen name="AskDraft" component={DraftScreen} />
          <Stack.Screen name="AskWrite" component={AskWriteScreen} />
          {/* Someone handed over an item and "Accept" was tapped: a whole page like the new task page */}
          <Stack.Screen name="AskStart" component={AskStartScreen} options={{ presentation: 'modal' }} />
          <Stack.Screen name="AskEdit" component={EditSayScreen} options={{ presentation: 'modal' }} />
          <Stack.Screen name="Ask" component={AskDetailScreen} />
          <Stack.Screen name="AskAnswer" component={AskAnswerScreen} />
          <Stack.Screen name="CloneAnswers" component={CloneAnswersScreen} />
          <Stack.Screen name="AskFull" component={AskFullScreen} />
          <Stack.Screen name="AskLog" component={AskLogScreen} />
          <Stack.Screen name="AskWindow" component={AskWindowScreen} />
          <Stack.Screen name="ContactProfile" component={ContactProfileScreen} />
          <Stack.Screen name="ChatInfo" component={ChatInfoScreen} />
          <Stack.Screen name="ChatSearch" component={ChatSearchScreen} />
          {/* M3b: the take-over side (askDelivered is the same page, used when coming in from a notification or Home after delivery) */}
          <Stack.Screen name="askIncoming" component={IncomingScreen} />
          <Stack.Screen name="askDelivered" component={IncomingScreen} />
          <Stack.Screen name="askIgnored" component={IgnoredScreen} />
          {/* Review an item handed out (M3c): askReviewItem is the same page, and it opens that item on entering */}
          <Stack.Screen name="askReview" component={ReviewScreen} />
          <Stack.Screen name="askReviewItem" component={ReviewScreen} />
          <Stack.Screen name="AskDecide" component={DecideScreen} />
          <Stack.Screen name="ScanContact" component={ScanContactScreen} options={{ presentation: 'fullScreenModal', contentStyle: { backgroundColor: '#000000' } }} />
          <Stack.Screen name="AddContact" component={AddContactScreen} />
          <Stack.Screen name="NewFriends" component={NewFriendsScreen} />
          <Stack.Screen name="MyCode" component={MyCodeScreen} />
          {/* Recovery code, new phone takes back with the recovery code  */}
          <Stack.Screen name="RecoveryCode" component={RecoveryCodeScreen} />
          <Stack.Screen name="RecoverWords" component={RecoverWordsScreen} />
          <Stack.Screen name="RecoverMail" component={RecoverMailScreen} />
          <Stack.Screen name="MoveWhat" component={MoveWhatScreen} />
          <Stack.Screen name="MoveEmail" component={MoveEmailScreen} />
          {/* Claim an ID in "Me > Account" (the check failed but it went in first), change ID: pushed up from the bottom, with a close X at the top left */}
          <Stack.Screen name="ClaimId" options={{ presentation: 'modal', contentStyle: { backgroundColor: t.grouped } }}>{({ navigation }) => <PickIdScreen mode="later" onDone={() => navigation.goBack()} />}</Stack.Screen>
          <Stack.Screen name="RenameId" options={{ presentation: 'modal', contentStyle: { backgroundColor: t.grouped } }}>{({ navigation }) => <PickIdScreen mode="rename" onDone={() => navigation.goBack()} />}</Stack.Screen>
          <Stack.Screen name="Blocked" component={BlockedScreen} />
          {/* My new device asks for a contact: check the 6 digits (tapping "Check" on the card in Home "needs you" comes in here, people-device-join.md) */}
          <Stack.Screen name="DeviceJoin" component={DeviceJoinScreen} />
          {/* Tap a number in "What you did" to see which ones */}
          <Stack.Screen name="RecapList" component={RecapListScreen} />
          <Stack.Screen name="RecapTask" component={RecapTaskScreen} />
          <Stack.Screen name="Revisit" component={RevisitScreen} />
          <Stack.Screen name="DailySource" component={DailySourceScreen} />
          <Stack.Screen name="Release" component={ReleaseScreen} />
          <Stack.Screen name="Diff" component={DiffScreen} />
          {/* The "Still running in the background" whole page */}
          <Stack.Screen name="Background" component={BackgroundScreen} />
          <Stack.Screen name="Projects" component={ProjectsScreen} />
          <Stack.Screen name="Project" component={ProjectScreen} />
          <Stack.Screen name="Rules" component={RulesScreen} />
          <Stack.Screen name="Stuck" component={StuckScreen} />
          <Stack.Screen name="RepeatTasks" component={RepeatTasksScreen} />
          <Stack.Screen name="HiddenTasks" component={HiddenTasksScreen} />
          <Stack.Screen name="SplitTasks" component={SplitTasksScreen} />
          <Stack.Screen name="NewTask" component={NewTaskScreen} options={{ presentation: 'modal' }} />
          <Stack.Screen name="Computers" component={ComputersScreen} />
          <Stack.Screen name="Device" component={DeviceScreen} />
          <Stack.Screen name="ConnectComputer" component={ConnectComputerScreen} />
          <Stack.Screen name="ScanCode" component={ScanCodeScreen} />
          <Stack.Screen name="Account" component={AccountScreen} />
          <Stack.Screen name="DeleteAccount" component={DeleteAccountScreen} />
          <Stack.Screen name="ChangePassword" component={ChangePasswordScreen} />
          <Stack.Screen name="Usage" component={UsageScreen} />
          {/* Pages reached from usage */}
          <Stack.Screen name="UsagePc" component={UsagePcScreen} />
          <Stack.Screen name="UsageMonth" component={UsageMonthScreen} />
          <Stack.Screen name="UsageTasks" component={UsageTasksScreen} />
          <Stack.Screen name="UsageTask" component={UsageTaskScreen} />
          {/* Usage of a contact (M3c) */}
          <Stack.Screen name="UsageContacts" component={UsageContactsScreen} />
          <Stack.Screen name="UsageContactsPeer" component={UsageContactsPeerScreen} />
          <Stack.Screen name="UsageHow" component={UsageHowScreen} />
          <Stack.Screen name="Log" component={LogScreen} />
          <Stack.Screen name="Auto" component={AutoScreen} />
          <Stack.Screen name="Settings" component={SettingsScreen} />
          <Stack.Screen name="Language" component={LanguageScreen} />
          <Stack.Screen name="Display" component={DisplayScreen} />
          <Stack.Screen name="About" component={AboutScreen} />
          <Stack.Screen name="Licenses" component={LicensesScreen} />
          <Stack.Screen name="Errors" component={ErrorsScreen} />
        </Stack.Navigator>
      )}
      {/* The account has a new sign-in (APN1): pops up from the bottom on any page, one at a time; after "Connected" and "Added" are dismissed it pops up again (two stacked system popups are unstable) */}
      {stage !== 'auth' && !connecting && !joining ? <LoginNoticeSheet /> : null}
      {/* First time entering Pane (the paths without scanning): after "Added" also ask about notifications (same as AP4) */}
      {stage === 'main' && !connecting ? <JoinedSheet /> : null}
      {/* Just connected by scan (AP4): after connecting this has already become the 4-tab set, and "Connected" is shown at the root */}
      <ScanResultSheet outcome={justConnected ? 'connected' : null} pcName={justConnected?.pcName} onClose={clearJustConnected} />
      {/* An ID set up on the computer is waiting for my confirmation (item 6 of the batch list): pops up from below on any page */}
      {stage === 'main' ? <IdAskSheet /> : null}
    </NavigationContainer>
  );
}
