// Me > Account. v1: email, sign-in methods, sign out.
// Also: your own avatar and name at the top (tap avatar to change photo, tap name to rename), "My QR code >";
// "Blocked people >" at the bottom (hidden when there are none).
// Change password goes to ChangePasswordScreen; delete account goes to DeleteAccountScreen. "Link another sign-in method" is not wired yet.
import React, { useState } from 'react';
import { Pressable, Switch, Text, TextInput, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { Group, Muted, Row } from '../../ui/primitives';
import { useTheme } from '../../theme/ThemeProvider';
import { useSession } from '../../services/session';
import { Page } from '../../ui/page';
import { PillButton } from '../../ui/kit';
import { Sheet } from '../../ui/Sheet';
import { Sym } from '../../ui/native';
import { radius } from '../../theme/tokens';
import { checkName } from '../../people/format.ts';
import { ids, peopleSnapshot, saveProfile, setMyId, suggestedName, usePeople, type SaveResult } from '../../people/store.ts';
import { renameState, type IdMe } from '../../people/ids.ts';
import { haptic } from '../../ui/native';
import { moveRowVisible } from './MoveScreens';
import { hostOf } from '../../people/moveFlow.ts';
import { API_BASE } from '../../services/api';
import { AvatarEdit } from '../contacts/avatarPick';

/** Sign-in methods row: Apple and Google are brand names, never translated in any language */
export function methodLabel(m: 'email' | 'apple' | 'google' | undefined, tr: (k: string) => string): string {
  return m === 'apple' ? 'Apple' : m === 'google' ? 'Google' : tr('me.methodEmail');
}

export function AccountScreen({ navigation }: { navigation: any }) {
  const { t: tr } = useTranslation();
  const { account, signOut, signOutClean } = useSession();
  const [asking, setAsking] = useState(false);
  const confirmSignOut = () => setAsking(true);
  const t = useTheme();
  const people = usePeople();
  const me = people.data.me;
  const shown = me?.name || suggestedName(people).name;
  const [naming, setNaming] = useState(false);
  const [err, setErr] = useState<SaveResult | null>(null);
  // Upload failed (offline, transient server error): the avatar is still swapped in, a grey line shows below, the app retries on its own later (store retryProfileSoon), and the grey line disappears once it goes through
  const [pending, setPending] = useState(false);
  // Changing the photo: name unchanged, only the avatar; if no name was ever set (old user who never opened Contacts), save the substituted name along with it
  const savePhoto = async (photo: string | null) => {
    setErr(null);
    setPending(false);
    const r = await saveProfile(shown, photo, false);
    if (r === 'net' || r === 'other') setPending(true);
    else if (r !== 'ok') setErr(r);
  };
  const peopleOn = people.server === 'ok';
  return (
    <View style={{ flex: 1 }}>
      <Page title={tr('me.account')}>
        {peopleOn ? (
          <View style={{ alignItems: 'center', gap: 8, paddingVertical: 6 }}>
            <AvatarEdit name={shown} email={account?.email} photo={me?.avatar} size={88} onPicked={(p) => (p.kind === 'photo' ? void savePhoto(p.b64) : p.kind === 'none' ? void savePhoto(null) : p.kind === 'error' ? setErr('photo') : null)} />
            <Pressable accessibilityRole="button" accessibilityLabel={`${tr('profileSetup.name')}，${shown}`} onPress={() => setNaming(true)} hitSlop={8} style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, minHeight: 44, opacity: pressed ? 0.5 : 1 })}>
              <Text style={{ color: t.text, fontSize: 22, lineHeight: 28, fontWeight: '700', textAlign: 'center', flexShrink: 1 }}>{shown}</Text>
              <Sym name="pencil" else="typeEdit" size={17} weight="medium" color={t.accentText} />
            </Pressable>
            {err ? <Text accessibilityLiveRegion="polite" style={{ color: t.redText, fontSize: 15, textAlign: 'center' }}>{tr(err === 'photo' ? 'profileSetup.photoFailed' : err === 'net' ? 'profileSetup.net' : 'profileSetup.other')}</Text> : null}
            {!err && pending && me?.dirty ? <Text accessibilityLiveRegion="polite" style={{ color: t.textSub, fontSize: 15, lineHeight: 20, textAlign: 'center' }}>{tr('profileSetup.photoPending')}</Text> : null}
          </View>
        ) : null}
        {peopleOn ? (
          <Group>
            {/* Short ID: only available when the server api_version >= 12 */}
            {people.myId ? (
              <Row
                title={tr(people.myId.name ? 'idRows.row' : 'idRows.claim')}
                value={people.myId.name ?? undefined}
                subtitle={idSub(people.myId, tr)}
                onPress={people.myId.name ? (renameState(people.myId, Date.now()).kind === 'can' ? () => navigation.navigate('RenameId') : undefined) : () => navigation.navigate('ClaimId')}
                chevron={!people.myId.name || renameState(people.myId, Date.now()).kind === 'can'}
              />
            ) : null}
            <Row title={tr('myCard.title')} onPress={() => navigation.navigate('MyCode')} />
            {/* Recovery code: right side says none, or the date it was generated */}
            <Row title={tr('recovery.row')} value={people.data.recoveryAt ? tr('recovery.made', { date: new Date(people.data.recoveryAt).toLocaleDateString() }) : tr('recovery.none')} onPress={() => navigation.navigate('RecoveryCode')} last />
          </Group>
        ) : null}
        {peopleOn && people.myId?.name ? (
          <Group>
            <Row
              title={tr('idRows.addById')}
              subtitle={people.myId.add_by_id ? undefined : tr('idRows.addByIdOff')}
              chevron={false}
              right={<Switch value={people.myId.add_by_id} onValueChange={(v) => void flip({ add_by_id: v })} accessibilityLabel={tr('idRows.addById')} />}
            />
            <Row
              title={tr('idRows.cardPublic')}
              subtitle={people.myId.card_public ? undefined : tr('idRows.cardPublicOff')}
              chevron={false}
              right={<Switch value={people.myId.card_public} onValueChange={(v) => void flip({ card_public: v })} accessibilityLabel={tr('idRows.cardPublic')} />}
              last
            />
          </Group>
        ) : null}
        <Group>
          {moveRowVisible() ? <Row title={tr('move.row')} value={hostOf(API_BASE)} onPress={() => navigation.navigate('MoveWhat')} /> : null}
          <Row title={tr('me.email')} value={account?.email ?? '—'} chevron={false} />
          {/* Change password only applies to email sign-in (Apple and Google sign-in have no password) */}
          <Row title={tr('me.loginMethod')} value={methodLabel(account?.method, tr)} chevron={false} last={(account?.method ?? 'email') !== 'email'} />
          {(account?.method ?? 'email') === 'email' ? <Row title={tr('account.changePassword')} onPress={() => navigation.navigate('ChangePassword')} last /> : null}
        </Group>
        <Muted>{tr('pairing.accountNote')}</Muted>
        <Group style={{ marginTop: 12 }}>
          <Row title={tr('me.signOut')} action onPress={confirmSignOut} />
          <Row title={tr('me.deleteAccount')} danger onPress={() => navigation.navigate('DeleteAccount')} last />
        </Group>
        {people.data.blocks.length ? (
          <Group>
            <Row title={tr('blocked.row')} value={String(people.data.blocks.length)} onPress={() => navigation.navigate('Blocked')} last />
          </Group>
        ) : null}
      </Page>
      <NameSheet visible={naming} value={shown} onClose={() => setNaming(false)} onSave={async (v) => {
        const r = await saveProfile(v, me?.avatar ?? null, false);
        if (r === 'ok') setNaming(false);
        return r;
      }} />
      <SignOutSheet visible={asking} onClose={() => setAsking(false)} signOut={signOut} signOutClean={signOutClean} />
    </View>
  );
}

/** Rename: one field (max 20 characters), a "Done" button; red text if it cannot be saved */
function NameSheet({ visible, value, onClose, onSave }: { visible: boolean; value: string; onClose: () => void; onSave: (v: string) => Promise<SaveResult> }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const [v, setV] = useState(value);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<SaveResult | null>(null);
  React.useEffect(() => {
    if (visible) {
      setV(value);
      setErr(null);
    }
  }, [visible, value]);
  const check = checkName(v);
  const go = async () => {
    if (check !== 'ok' || busy) return;
    setBusy(true);
    const r = await onSave(v);
    setBusy(false);
    if (r !== 'ok') setErr(r);
  };
  return (
    <Sheet visible={visible} onDismiss={onClose} title={tr('profileSetup.name')}>
      <View style={{ gap: 10 }}>
        <TextInput value={v} onChangeText={(x) => (setV(x), setErr(null))} autoFocus autoCorrect={false} returnKeyType="done" onSubmitEditing={go} accessibilityLabel={tr('profileSetup.name')} clearButtonMode="while-editing" style={{ minHeight: 52, borderRadius: radius.group, borderCurve: 'continuous', paddingHorizontal: 16, fontSize: 17, backgroundColor: t.card, color: t.text }} />
        {check === 'too_long' || err ? <Text accessibilityLiveRegion="polite" style={{ color: t.redText, fontSize: 15, lineHeight: 20, paddingHorizontal: 8 }}>{tr(check === 'too_long' ? 'profileSetup.tooLong' : err === 'net' ? 'profileSetup.net' : 'profileSetup.other')}</Text> : null}
        <PillButton kind="primary" feel="done" label={tr('profileSetup.done')} disabled={check !== 'ok'} status={busy ? 'busy' : undefined} onPress={go} />
      </View>
    </Sheet>
  );
}

/**
 * Sign out? Three full-width rows: "Sign out", "This is someone else's phone, sign out and wipe everything", "Don't sign out".
 * Confirmation popups: a white card sliding up from the bottom, a light-red full row does the thing, a light-grey full row cancels.
 * After signing out the whole navigation switches to the login screen, so this page is gone and need not go back.
 */
function SignOutSheet({ visible, onClose, signOut, signOutClean }: { visible: boolean; onClose: () => void; signOut: () => Promise<void>; signOutClean: () => Promise<void> }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(false);
  const close = () => {
    if (busy) return;
    setErr(false);
    onClose();
  };
  return (
    <Sheet visible={visible} onDismiss={close} title={tr('pairing.logoutTitle')} body={tr('pairing.logoutBody')}>
      {err ? <Text accessibilityLiveRegion="polite" style={{ color: t.redText, fontSize: 15, lineHeight: 20, paddingHorizontal: 8 }}>{tr('pairing.forgetNeedNet')}</Text> : null}
      <View style={{ gap: 10 }}>
        <PillButton
          label={tr('pairing.signOutConfirm')}
          danger
          feel="done"
          disabled={busy}
          onPress={async () => {
            setBusy(true);
            await signOut();
            setBusy(false);
            onClose();
          }}
        />
        <PillButton
          label={tr('pairing.logoutForget')}
          danger
          feel="done"
          disabled={busy}
          onPress={async () => {
            setBusy(true);
            setErr(false);
            try {
              await signOutClean();
              onClose();
            } catch {
              // Server unreachable: this phone is still in the account and nothing was cleared; tell the user to retry once online
              setErr(true);
            } finally {
              setBusy(false);
            }
          }}
        />
        <PillButton label={tr('pairing.logoutKeep')} disabled={busy} onPress={close} />
      </View>
    </Sheet>
  );
}

/** Small text under the ID row: if changed within the past year, say from which date it can be changed again; once all 3 are used, say it can no longer be changed */
function idSub(me: IdMe, tr: TFunction): string | undefined {
  if (!me.name) return undefined;
  const r = renameState(me, Date.now());
  if (r.kind === 'after') return tr('idRows.after', { date: new Date(r.at).toLocaleDateString() });
  if (r.kind === 'full') return tr('idRows.full');
  return undefined;
}

/** Two switches: flip as tapped first, flip back if sending fails */
async function flip(patch: { add_by_id?: boolean; card_public?: boolean }) {
  const before = peopleSnapshot().myId;
  if (!before) return;
  haptic('pick');
  setMyId({ ...before, ...patch });
  try {
    setMyId(await ids.settings(patch));
  } catch {
    setMyId(before);
  }
}
