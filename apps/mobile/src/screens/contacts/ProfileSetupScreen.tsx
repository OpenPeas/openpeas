// 'What is your name?' (name required, avatar can be skipped, the name is filled in first);
// if the new user agreement is not yet agreed, a checkbox above 'Done' must be ticked before it can be tapped, and tapping while unticked shakes the box; this screen cannot be skipped (no back, no 'Skip').
// Used in two places: just after login, before the home page (the profile set in RootNavigator); and the first time an old user taps into Contacts (it replaces the whole page in ContactsScreen).
import React, { useMemo, useState } from 'react';
import { KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTheme } from '../../theme/ThemeProvider';
import { radius } from '../../theme/tokens';
import { PillButton, Shake } from '../../ui/kit';
import { Sym } from '../../ui/native';
import { haptic } from '../../ui/native';
import { checkName } from '../../people/format.ts';
import { readyToSave } from '../../people/profile.ts';
import { saveProfile, suggestedName, usePeople, type SaveResult } from '../../people/store.ts';
import { useOpenLegal, useServerConfig } from '../pairing/legalLinks.ts';
import { AvatarEdit } from './avatarPick';
import { useFooterLift, useHideTabBar } from '../../ui/footerLift';

export function ProfileSetupScreen({ onDone, inTab }: { onDone?: () => void; /** export function ProfileSetupScreen({ onDone, inTab }: { onDone?: () => void; /** placed inside the contacts tab (a tab bar below), so the top needs no extra status-bar space */ inTab?: boolean }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const insets = useSafeAreaInsets();
  const lift = useFooterLift();
  // opened from the 'Contacts' tab: the tab bar is hidden so 'Done' is no longer pressed against it
  useHideTabBar(!!inTab);
  const s = usePeople();
  const first = useMemo(() => suggestedName(s), []); // eslint-disable-line react-hooks/exhaustive-deps
  const [name, setName] = useState(first.name || (first.source === 'hidden' ? tr('profileSetup.newFriend') : ''));
  const [photo, setPhoto] = useState<string | null>(s.data.me?.avatar ?? s.hint.avatar ?? null);
  // Google // the Google photo is downloaded only after login: it arrives while this screen is open, and replaces the avatar if they have not changed it yet
  const touched = React.useRef(false);
  React.useEffect(() => {
    if (!touched.current && !photo && s.hint.avatar) setPhoto(s.hint.avatar);
  }, [s.hint.avatar]); // eslint-disable-line react-hooks/exhaustive-deps
  const [agreed, setAgreed] = useState(false);
  const [shake, setShake] = useState(0);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<SaveResult | null>(null);
  const cfg = useServerConfig();
  const openLegal = useOpenLegal(cfg);
  const terms = s.needTerms;
  const check = checkName(name);
  const canTap = check === 'ok' && !busy;

  const go = async () => {
    if (check !== 'ok') return;
    if (terms && !agreed) {
      haptic('warn');
      setShake(Date.now());
      return;
    }
    setBusy(true);
    setErr(null);
    const pic = readyToSave(name, photo) === 'avatar_too_big' ? null : photo;
    const r = await saveProfile(name, pic, terms && agreed);
    setBusy(false);
    if (r === 'ok') return onDone?.();
    if (pic !== photo) return setErr('photo');
    setErr(r);
  };

  // the line under 'Name': says where it came from by login method; once changed it is no longer shown
  const sourceLine = first.source === 'apple' ? 'profileSetup.fromApple' : first.source === 'google' ? 'profileSetup.fromGoogle' : first.source === 'email' ? 'profileSetup.fromEmail' : null;
  const agree = tr('profileSetup.agree');
  const word = tr('profileSetup.termsWord');
  const at = agree.indexOf(word);

  return (
    <KeyboardAvoidingView style={{ flex: 1, backgroundColor: t.grouped }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <ScrollView keyboardShouldPersistTaps="handled" contentInsetAdjustmentBehavior="never" contentContainerStyle={[styles.wrap, { paddingTop: (inTab ? insets.top : insets.top + 24) + 24 }]}>
        <Text accessibilityRole="header" style={[styles.title, { color: t.text }]}>{tr('profileSetup.title')}</Text>
        <Text style={[styles.sub, { color: t.textSub }]}>{tr('profileSetup.sub')}</Text>

        <View style={{ marginTop: 28 }}>
          <AvatarEdit name={name} email={s.email} photo={photo} size={112} onPicked={(p) => ((touched.current = p.kind === 'photo' || p.kind === 'none' || touched.current), p.kind === 'photo' ? (setPhoto(p.b64), setErr(null)) : p.kind === 'none' ? setPhoto(null) : null)} />
        </View>
        {err === 'photo' ? (
          <Pressable accessibilityRole="button" onPress={go} hitSlop={8}>
            <Text accessibilityLiveRegion="polite" style={[styles.red, { color: t.redText, textAlign: 'center' }]}>{tr('profileSetup.photoFailed')}</Text>
          </Pressable>
        ) : null}

        <View style={{ gap: 8, marginTop: 28 }}>
          <View style={[styles.field, { backgroundColor: t.card }]}>
            <Text style={{ color: t.textSub, fontSize: 17 }}>{tr('profileSetup.name')}</Text>
            <TextInput
              value={name}
              onChangeText={(v) => (setName(v), setErr(null))}
              accessibilityLabel={tr('profileSetup.name')}
              returnKeyType="done"
              onSubmitEditing={go}
              autoCorrect={false}
              style={{ flex: 1, color: t.text, fontSize: 20, fontWeight: '600', paddingVertical: 0, textAlign: 'right' }}
              clearButtonMode="while-editing"
            />
          </View>
          {check === 'too_long' ? (
            <Text accessibilityLiveRegion="polite" style={[styles.note, { color: t.redText }]}>{tr('profileSetup.tooLong')}</Text>
          ) : sourceLine && name === first.name ? (
            <Text style={[styles.note, { color: t.textSub }]}>{tr(sourceLine)}</Text>
          ) : null}
        </View>
      </ScrollView>

      <View style={[styles.footer, { paddingBottom: lift }]}>
        {terms ? (
          <Shake at={shake} style={{ gap: 6 }}>
            <Pressable accessibilityRole="checkbox" accessibilityState={{ checked: agreed }} accessibilityLabel={agree} onPress={() => (haptic('pick'), setAgreed(!agreed))} style={styles.agreeRow} hitSlop={6}>
              <View style={[styles.box, agreed ? { backgroundColor: t.primary, borderColor: t.primary } : { borderColor: t.textFaint }]}>
                {agreed ? <Sym name="checkmark" else="checkTiny" size={13} color={t.primaryText} weight="bold" /> : null}
              </View>
              <Text style={{ flex: 1, color: t.text, fontSize: 16, lineHeight: 22 }}>
                {at >= 0 ? (
                  <>
                    {agree.slice(0, at)}
                    <Text style={{ color: t.accentText, fontWeight: '600' }} onPress={() => openLegal('terms')} accessibilityRole="link">{word}</Text>
                    {agree.slice(at + word.length)}
                  </>
                ) : agree}
              </Text>
            </Pressable>
            <Text style={{ color: t.textSub, fontSize: 14, lineHeight: 20, paddingLeft: 32 }}>{tr('profileSetup.rule')}</Text>
          </Shake>
        ) : null}
        {err === 'net' || err === 'other' || err === 'terms' ? (
          <Text accessibilityLiveRegion="polite" style={[styles.red, { color: t.redText, textAlign: 'center' }]}>{tr(err === 'net' ? 'profileSetup.net' : 'profileSetup.other')}</Text>
        ) : null}
        {/* when the agreement is unticked 'Done' looks grey but can be tapped: tapping shakes the box */}
        {/* this outer layer only catches 'tapped while unticked, shake'; screen readers still land on 'Done' inside */}
        <Pressable accessible={false} accessibilityRole="none" disabled={!canTap} onPress={terms && !agreed ? go : undefined}>
          <View pointerEvents={terms && !agreed ? 'none' : 'auto'}>
            <PillButton kind="primary" feel="done" label={tr('profileSetup.done')} status={busy ? 'busy' : undefined} disabled={!canTap || (terms && !agreed)} onPress={go} />
          </View>
        </Pressable>
      </View>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  wrap: { paddingHorizontal: 24, paddingBottom: 24, flexGrow: 1 },
  title: { fontSize: 30, lineHeight: 37, fontWeight: '700', textAlign: 'center' },
  sub: { fontSize: 17, lineHeight: 24, textAlign: 'center', marginTop: 8 },
  field: { minHeight: 56, borderRadius: radius.group, borderCurve: 'continuous', paddingHorizontal: 18, flexDirection: 'row', alignItems: 'center', gap: 12 },
  note: { fontSize: 14, lineHeight: 19, paddingHorizontal: 18 },
  red: { fontSize: 15, lineHeight: 20, marginTop: 8 },
  footer: { paddingHorizontal: 24, paddingTop: 10, gap: 12, width: '100%', maxWidth: 560, alignSelf: 'center' },
  agreeRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 10 },
  box: { width: 22, height: 22, borderRadius: 6, borderWidth: 1.5, alignItems: 'center', justifyContent: 'center', marginTop: 0 },
});
